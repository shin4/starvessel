import type { Messages } from '../types';
import { app } from './app';
import { commandPalette } from './commandPalette';
import { common } from './common';
import { composer } from './composer';
import { diffDialog } from './diffDialog';
import { emptyDesk } from './emptyDesk';
import { errors } from './errors';
import { ime } from './ime';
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
  ime,
  app,
  commandPalette,
  leftRail,
  loopStage,
  porthole,
  turnStream,
  composer,
  settings,
  markdown,
  m0Spike,
};
