import type { Messages } from '../types';
import { app } from './app';
import { common } from './common';
import { composer } from './composer';
import { diffDialog } from './diffDialog';
import { emptyDesk } from './emptyDesk';
import { errors } from './errors';
import { leftRail } from './leftRail';
import { loopStage } from './loopStage';
import { m0Spike } from './m0Spike';
import { markdown } from './markdown';
import { porthole } from './porthole';
import { settings } from './settings';
import { topBar } from './topBar';
import { turnStream } from './turnStream';

export const en: Messages = {
  common,
  errors,
  topBar,
  diffDialog,
  emptyDesk,
  app,
  leftRail,
  loopStage,
  porthole,
  turnStream,
  composer,
  settings,
  markdown,
  ...(import.meta.env.DEV ? { m0Spike } : {}),
};
