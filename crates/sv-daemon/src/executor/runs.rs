use super::*;
use crate::keychain::BoundSecret;
use sv_llm::{LlmMessage, LlmRequest, LlmStreamEvent as Event, ProviderProfile, ProvidersConfig, ToolDefinition};

pub(super) enum Job {
    Chat(Box<(ProviderProfile, LlmRequest, BoundSecret, String)>),
    Peer(PeerInfo, Box<HandoffSpec>),
}

fn message(e: &SessionEntry) -> Option<LlmMessage> {
    let text = e.text.clone().unwrap_or_default();
    Some(match e.entry_type {
        Kind::Assistant => LlmMessage::Assistant {
            text,
            thought: e.thought.clone(),
            tool_calls: e.tool_calls.clone().unwrap_or_default(),
        },
        Kind::ToolResult => LlmMessage::ToolResult {
            id: e.call_id.clone()?,
            name: e.tool_name.clone().unwrap_or_default(),
            output: e.output.clone().or_else(|| e.summary.clone()).unwrap_or_default(),
        },
        Kind::User | Kind::Steer | Kind::FollowUp => LlmMessage::User(text),
        _ => return None,
    })
}
fn tools() -> Vec<ToolDefinition> {
    [
        ("read", "path"),
        ("write", "path text"),
        ("edit", "path old new"),
        ("grep", "path pattern"),
        ("find", "path glob"),
        ("exec", "command"),
    ]
    .into_iter()
    .map(|(name, fields)| {
        let mut props = json!({});
        let required: Vec<_> = fields.split_whitespace().collect();
        for k in &required {
            props[*k] = json!({"type":"string"});
        }
        ToolDefinition {
            name: name.into(),
            description: name.into(),
            parameters: json!({"type":"object","properties":props,"required":required}),
        }
    })
    .collect()
}

impl<L: LlmPort, R: RuntimePort, B: SecretBackend> EffectExecutor<L, R, B> {
    pub(super) fn prepare(&self, s: &mut State<B>, entries: &[SessionEntry]) -> Result<Job> {
        let file = self.home.join("providers.toml");
        let mut config = if file.try_exists()? { ProvidersConfig::load(file)? } else { ProvidersConfig::default() };
        let name = &s.config.active_provider;
        let profile = config.providers.remove(name).ok_or(Invalid)?;
        let secret = s.keys.resolve_for_request(name, &profile.base_url)?;
        let mut request = LlmRequest {
            model: s.config.active_model.clone(),
            messages: entries.iter().filter_map(message).collect(),
            ..Default::default()
        };
        if entries[0].workspace.is_some() {
            request.tools = tools();
        }
        if let Some(items) = entries.iter().rev().find_map(|e| e.items.as_ref().filter(|_| e.entry_type == Kind::Notes))
        {
            request.system.push(sv_llm::SystemSegment { text: items.join("\n"), cacheable: false });
        }
        Ok(Job::Chat(Box::new((profile, request, secret, entries.last().unwrap().id.clone()))))
    }

    pub(super) fn start(self: &Arc<Self>, s: &mut State<B>, id: String, job: Job) {
        let (cancel, mut stop) = watch::channel(false);
        let (tx, rx) = mpsc::unbounded_channel();
        let peer = matches!(job, Job::Peer(..)).then_some(tx);
        s.runs.insert(id.clone(), Run { cancel, peer, again: false, deferred: None, buffer: VecDeque::new() });
        let this = self.clone();
        let busy = self.active();
        tokio::spawn(async move {
            let _busy = busy;
            let result = tokio::select! {
                biased;
                _ = stop.changed() => Ok(()),
                result = this.run(&id, job, rx) => result,
            };
            let s = &mut *this.state.lock().unwrap();
            let run = s.runs.remove(&id).unwrap();
            s.pending.retain(|_, p| p.req.session_id != id);
            let next = (|| -> Result<()> {
                for e in run.deferred.into_iter().flatten() {
                    this.append(s, &id, e)?;
                }
                if *stop.borrow() {
                    return Ok(());
                }
                result?;
                if run.again {
                    let job = this.prepare(s, &history(&this.load(&id)?, false)?)?;
                    this.start(s, id.clone(), job);
                }
                Ok(())
            })();
            if let Err(e) = next {
                let mut entry = new_entry(Kind::Assistant, None);
                entry.interrupted = Some(true);
                entry.summary = Some(e.to_string());
                let _ = this.append(s, &id, entry);
            }
        });
    }
    async fn run(&self, id: &str, job: Job, rx: mpsc::UnboundedReceiver<PeerControl>) -> Result<()> {
        let input = match job {
            Job::Chat(input) => input,
            Job::Peer(info, spec) => {
                let (tx, mut events) = mpsc::channel(32);
                let mut entry = new_entry(Kind::Assistant, None);
                let root = spec.workspace_root.clone();
                let consume = async {
                    while let Some(event) = events.recv().await {
                        let s = &mut *self.state.lock().unwrap();
                        match event {
                            PeerEvent::ConfirmRequested { req, .. } => {
                                s.confirm(Pending { req, facts: None, resume: None })
                            }
                            PeerEvent::Progress { track_id, message, .. }
                            | PeerEvent::OutputChunk { track_id, text: message } => {
                                s.delta(id, StreamDelta::TextDelta { entry_id: track_id, chunk: message })
                            }
                            PeerEvent::Completed { summary, .. } => return Ok(summary),
                            PeerEvent::Failed { .. } => return Err(Invalid),
                            _ => {}
                        }
                    }
                    Err(Invalid)
                };
                let effect = async { tokio::try_join!(self.rt.delegate(info, *spec, rx, tx), consume) };
                let (_, summary) = observe(&self.rt, &root, FileChangeSource::ExternalPeer, &mut entry, effect).await?;
                entry.text = Some(summary);
                return self.append(&mut self.state.lock().unwrap(), id, entry);
            }
        };
        let (profile, request, secret, turn) = *input;
        let (tx, events) = mpsc::channel(64);
        let (_, entry) =
            tokio::try_join!(self.llm.stream_chat(profile, request, secret, tx), self.consume(id, events))?;
        let calls = entry.tool_calls.clone().unwrap_or_default();
        {
            let s = &mut *self.state.lock().unwrap();
            let run = s.runs.get_mut(id).ok_or(NotFound)?;
            run.buffer.clear();
            if !calls.is_empty() {
                run.deferred = Some(Vec::new());
            }
            self.append(s, id, entry.clone())?;
            s.delta(
                id,
                StreamDelta::StreamDone { entry_id: entry.id, tokens_generated: entry.usage.map(|u| u.output) },
            );
        }
        for mut call in calls {
            let mut e = new_entry(Kind::ToolResult, None);
            let outcome = self.perform(id, &turn, &mut call, &mut e).await;
            let (ok, text, blob) = outcome.unwrap_or_else(|err| (false, err.to_string(), None));
            e.call_id = Some(call.id);
            e.tool_name = Some(call.name);
            e.output = Some(text);
            e.ok = Some(ok);
            e.blob = blob;
            self.append(&mut self.state.lock().unwrap(), id, e)?;
        }
        Ok(())
    }
    async fn perform(
        &self,
        id: &str,
        turn: &str,
        call: &mut ToolCallItem,
        entry: &mut SessionEntry,
    ) -> Result<(bool, String, Option<String>)> {
        let (tx, rx) = oneshot::channel();
        self.gate(
            &mut self.state.lock().unwrap(),
            id,
            &call.name,
            target(&call.name, &call.args)?,
            &call.args.to_string(),
            Some(tx),
        )?;
        let (args, approved) = rx.await.map_err(|_| PermissionDenied)?;
        call.args = args;
        let (secrets, config) = {
            let s = self.state.lock().unwrap();
            (s.keys.loaded_secrets(), s.config.clone())
        };
        let tree = self.load(id)?;
        let root = workspace(&tree)?;
        let effect = self.rt.tool(ToolInvocation {
            root,
            session: id,
            turn,
            call,
            approved: approved.as_ref(),
            secrets,
            config: &config,
        });
        if call.name == "exec" {
            observe(&self.rt, root, FileChangeSource::ExternalExec, entry, effect).await
        } else {
            effect.await
        }
    }

    async fn consume(&self, id: &str, mut events: mpsc::Receiver<Event>) -> Result<SessionEntry> {
        let mut e = new_entry(Kind::Assistant, None);
        let mut chunk = String::new();
        let mut thought = false;
        let mut deadline = Instant::now();
        let flush = |chunk: &mut String, thought| {
            if chunk.is_empty() {
                return;
            }
            let entry_id = e.id.clone();
            let chunk = std::mem::take(chunk);
            let part = if thought {
                StreamDelta::ThoughtDelta { entry_id, chunk }
            } else {
                StreamDelta::TextDelta { entry_id, chunk }
            };
            self.state.lock().unwrap().delta(id, part);
        };
        loop {
            let event = tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline), if !chunk.is_empty() => {
                    flush(&mut chunk, thought);
                    continue;
                }
                event = events.recv() => event.ok_or(sv_llm::LlmError::UnexpectedEof)?,
            };
            let (thinking, part) = match event {
                Event::TextDelta(text) => {
                    e.text.get_or_insert_default().push_str(&text);
                    (false, text)
                }
                Event::ThoughtDelta(text) => (true, text),
                Event::Done { assembled_thought, tool_calls, usage, truncated_tool_calls, .. } => {
                    flush(&mut chunk, thought);
                    e.thought = assembled_thought;
                    e.usage = usage.or(e.usage);
                    e.tool_calls = (!truncated_tool_calls && !tool_calls.is_empty()).then_some(tool_calls);
                    return Ok(e);
                }
                Event::Usage(u) => {
                    e.usage = Some(u);
                    continue;
                }
                Event::ToolCallDelta { .. } => continue,
            };
            if thinking != thought {
                flush(&mut chunk, thought);
            }
            if chunk.is_empty() {
                deadline = Instant::now() + Duration::from_millis(30);
            }
            thought = thinking;
            chunk.push_str(&part);
        }
    }
}
