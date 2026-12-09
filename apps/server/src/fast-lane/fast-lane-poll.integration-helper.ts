// #283 集成测试用：等后台异步动作跑到某个状态（只让出事件循环，不睡固定时长）。
// 单独放一个文件：持有 herdr 派发口的帮手文件不准用定时器（orca/no-hub-timer-dispatch）。

/** 条件成立返回 true；超时返回 false（由调用方决定是失败还是改走别的路）。 */
export async function pollUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) return false;
    await new Promise<void>((resolve) => { setImmediate(resolve); });
  }
  return true;
}

export async function waitFor(check: () => boolean, label: string, timeoutMs = 2_500): Promise<void> {
  if (!(await pollUntil(check, timeoutMs))) throw new Error(`timed out waiting for: ${label}`);
}
