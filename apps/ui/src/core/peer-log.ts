// A session has at most one live peer. Snapshots cover resubscription,
// ordinary status updates carry no log history.
export class PeerLog {
  private trackId = '';
  private lines: string[] = [];
  private listeners = new Set<(line: string) => void>();

  has(trackId: string) {
    return this.trackId === trackId;
  }

  snapshot(trackId: string, lines: string[]) {
    if (!this.has(trackId)) {
      this.trackId = trackId;
      this.lines = [];
      this.listeners.clear();
    }
    for (let i = this.lines.length; i < lines.length; i++) this.append(trackId, i, lines[i]);
  }

  append(trackId: string, offset: number, text: string) {
    if (!this.has(trackId) || offset !== this.lines.length) return;
    this.lines.push(text);
    for (const listener of this.listeners) listener(text);
  }

  listen(trackId: string, receive: (line: string) => void) {
    if (this.has(trackId)) {
      this.lines.forEach(receive);
      this.listeners.add(receive);
    }
    return () => { this.listeners.delete(receive); };
  }
}
