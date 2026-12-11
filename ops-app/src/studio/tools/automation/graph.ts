// Workflow graph types (the server's graph schema, server/ops/studio-tools/automation/graph.ts).
export type NodeType = 'trigger' | 'condition' | 'action' | 'ai_step' | 'wait' | 'human_approval';
export interface GNode { key: string; label: string; type: NodeType; x: number; y: number; instructions: string; config: Record<string, any> }
export interface GEdge { from: string; to: string; branch: 'true' | 'false' | null }
export interface Graph { nodes: GNode[]; edges: GEdge[] }

export const TYPE_TEXT: Record<NodeType, string> = { trigger: 'Trigger', condition: 'Condition', action: 'Action', ai_step: 'AI step', wait: 'Wait', human_approval: 'Human approval' };
