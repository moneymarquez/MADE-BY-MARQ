import { useResource } from '../lib';

/** True for the owner while the sprint is on (OPS_FLAG_SPRINT). */
export function useSprintOn() {
  const [r] = useResource<{ enabled: boolean }>('/api/sprint/status');
  return r.state === 'ready' && r.data.enabled;
}
