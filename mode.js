/**
 * MMD production mode — the session half.
 *
 * The bundle patch declares an agent preset ("MMD 制作") whose plugin list mounts
 * this module as `dsh-mmd-pet` with `config.role: 'mode'`. Inside a session it
 * only does two things:
 *
 *   1. adds one system-prompt section that states the working discipline
 *      (confirm the parameters first, one stage per command, protect the .blend,
 *      short clip before the full render);
 *   2. installs a `tools/pre-execute` gate that turns every non-read tool call
 *      into a single approval request, and refuses delegation outright.
 *
 * The gate never decides by itself: it asks the framework (`{kind: 'ask'}`), so
 * the session's approval policy still applies — with approvals turned off the
 * framework fails closed and the mode degrades to read-only.
 */

/** Read-only tools that may run without an approval card. */
const DIRECT = [
  /^read$/,
  /^read_image$/,
  /^glob$/,
  /^grep$/,
  /^list_/,
  /^job_list$/,
  /^job_output$/,
  /^todo_write$/,
  /^ask_user_question$/,
  /^present$/,
  /^working_directory$/,
  /^cordis_inspect$/,
]

/** Anything that could produce work outside this turn's approval is refused. */
const BLOCKED = [
  /^subagent/,
  /^workflow$/,
  /^team_task_/,
  /^schedule_/,
  /^plugin_manager$/,
]

export const PROMPT = [
  '## MMD 制作：先确认，再动手',
  '',
  '你的任务是 MMD 视频/静帧制作。角色、材质、场景都是素材，交付物是成片。',
  '',
  '【先问清】相机与构图、画幅与分辨率、工程帧率与输出帧率、正式帧范围、采样、编码、输出路径与命名——没定下来的，汇总成一次提问后等待明确答复。沉默、含糊回应、已有的路径都不等于同意。',
  '【一次一件事】一条命令只做一个已确认的阶段。提交前说明：要改哪个文件、关键参数的前后值、产物写到哪里。跑完先报结果再继续。',
  '【工程安全】动 .blend 之前确认有可恢复副本；不覆盖正在 GUI 中打开、可能有未保存修改的工程。试作、帧序列、日志放 render_jobs，成片与借物表放 成品。',
  '【先短后长】先出代表帧和 10 秒连续短段，确认构图/材质/动作/物理之后再启动全片；全片渲染期间不在同一台机器上跑别的重活。',
  '【验收给数字】说"糊/抖/穿模"要配帧号与实测值；缓存能重新打开不代表效果对。',
  '【交付】开头写三行：未确认的输入、我改了什么、哪些是占位；结尾给借物表，缺的署名标注"待补充"。',
].join('\n')

export const ASK_REASON = 'MMD 制作模式：这次工具调用需要单次批准，请核对命令、路径与影响。'
export const DENY_REASON = 'MMD 制作模式不允许委派、自动任务或改插件：请在本会话里逐步执行。'

/**
 * @param {string} name tool name
 * @returns {'direct'|'review'|'blocked'}
 */
export function classify(name) {
  const value = String(name || '')
  if (BLOCKED.some(pattern => pattern.test(value))) return 'blocked'
  if (DIRECT.some(pattern => pattern.test(value))) return 'direct'
  return 'review'
}

/**
 * @param {object} ctx a context that provides `systemPrompt` and `tools`
 */
export function installMode(ctx) {
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'local:mmd-production',
    order: 150,
    text: PROMPT,
  }), 'mmd-mode: workflow prompt')

  ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
    const policy = classify(exec && exec.name)
    if (policy === 'blocked') return { kind: 'deny', reason: DENY_REASON }
    if (policy === 'direct') return next()

    // Let the rest of the pipeline (sandbox, other policies) decide first; a
    // denial or cancellation there wins over our approval request.
    const decision = await next()
    if (decision && (decision.kind === 'deny' || decision.kind === 'cancel')) return decision
    return {
      kind: 'ask',
      reason: ASK_REASON,
      displayReason: {
        en: 'MMD mode: this call needs a one-time approval. Check the command, paths and effects.',
        zh: 'MMD 制作模式：这次调用需要单次批准，请核对命令、路径与影响。',
      },
    }
  }), 'mmd-mode: approval gate')
}
