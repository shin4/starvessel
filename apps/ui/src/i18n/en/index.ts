import type { Messages } from '../types';
import { app } from './app';
import { commandPalette } from './commandPalette';
import { common } from './common';
import { composer } from './composer';
import { diffDialog } from './diffDialog';
import { emptyDesk } from './emptyDesk';
import { errors } from './errors';
import { gauge } from './gauge';
import { ime } from './ime';
import { leftRail } from './leftRail';
import { lens } from './lens';
import { loopStage } from './loopStage';
import { luminousLens } from './luminousLens';
import { m0Spike } from './m0Spike';
import { markdown } from './markdown';
import { remember } from './remember';
import { settings } from './settings';
import { topBar } from './topBar';
import { turnStream } from './turnStream';

export const en: Messages = {
  common,
  errors,
  topBar,
  diffDialog,
  emptyDesk,
  gauge,
  ime,
  app,
  commandPalette,
  leftRail,
  lens,
  remember,
  loopStage,
  luminousLens,
  turnStream,
  composer,
  settings,
  markdown,
  m0Spike,
};
