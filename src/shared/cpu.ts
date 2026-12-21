/**
 * CPU-usage preset -> encoder thread count.
 *
 * The Settings screen has always had a CPU Usage control; this is the mapping that
 * makes it real. It is passed to the engine as `-threads`, so "low" really uses a
 * quarter of the cores and "high" really uses all of them.
 *
 * Pure on purpose: the caller supplies the core count, so it can be unit tested and
 * used from the main process without importing Node.
 */
export type CpuUsage = 'low' | 'medium' | 'high';

export function threadsForCpuUsage(usage: CpuUsage, cpuCount: number): number {
  const cores = Math.max(1, Math.floor(cpuCount) || 1);
  switch (usage) {
    case 'low':
      return Math.max(1, Math.floor(cores * 0.25));
    case 'high':
      return cores;
    case 'medium':
    default:
      return Math.max(1, Math.floor(cores * 0.5));
  }
}
