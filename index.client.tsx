import type { PluginClientContext } from '@getpaseo/plugin/client';
import { registerGoalPills } from './client/pills';

export default function contribute(client: PluginClientContext) {
  const stopPills = registerGoalPills(client);
  return async function cleanupGoalClient() { await stopPills(); };
}
