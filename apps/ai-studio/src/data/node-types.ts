import type { PaletteItemOrGroup } from '@workflowbuilder/sdk';

import { aiAgentPaletteItem } from '../nodes/ai-agent';
import { cliAgentPaletteItem } from '../nodes/cli-agent';
import { decisionPaletteItem } from '../nodes/decision';
import { humanDecisionPaletteItem } from '../nodes/human-decision';
import { mcpServerPaletteItem } from '../nodes/mcp-server';
import { reviewPaletteItem } from '../nodes/review';
import { triggerPaletteItem } from '../nodes/trigger';
import { visualizePaletteItem } from '../nodes/visualize';

export const aiStudioNodeTypes: PaletteItemOrGroup[] = [
  {
    label: 'AI Studio',
    isOpen: true,
    groupItems: [
      triggerPaletteItem,
      aiAgentPaletteItem,
      cliAgentPaletteItem,
      mcpServerPaletteItem,
      decisionPaletteItem,
      humanDecisionPaletteItem,
      reviewPaletteItem,
      visualizePaletteItem,
    ],
  },
];
