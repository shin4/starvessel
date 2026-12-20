import type { Messages } from '../types';

export const common: Messages['common'] = {
  productName: 'StarVessel',
  documentTitle: 'StarVessel — Luminous Studio Desk',
  taskStatus: 'Task status',
  beats: ['Context', 'Thinking', 'Tool', 'Answer'],
  buckets: {
    system: 'System',
    rules_and_notes: 'Rules & notes',
    files_and_tools: 'Files & tools',
    conversation: 'Conversation',
  },
  justNow: 'Just now',
  minutesAgo: (n: number) => `${n} min ago`,
};
