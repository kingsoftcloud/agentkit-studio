// Lobe Eval's published 30-case / 90-outcome slice, reviewed through 2026-09-07.
// Use exact model ids only. Scores for a versioned endpoint must match that
// version, and these pass rates never participate in RouteMind selection.
export const LOBE_EVAL_URL = 'https://lobehub.com/zh/blog/lobe-eval-real-world-agent-benchmark';
const results = {
  'claude-fable-5.1': [['max', 26, 82]],
  'claude-fable-5': [['max', 25, 81]],
  'muse-spark-1.3': [['xhigh', 25, 80]],
  'kimi-k3': [['max', 25, 79]],
  'gpt-6-astra': [['max', 24, 83]],
  'claude-opus-5': [['max', 24, 81]],
  'gpt-5.6-sol': [['max', 23, 81], ['medium / 默认', 23, 75]],
  'glm-5.3': [['max', 23, 80]],
  'gemini-3.8-flash': [['默认', 21, 77]],
  'glm-5.3-flash': [['max', 18, 78]],
  'claude-sonnet-4.6': [['默认', 18, 72]],
  'doubao-seed-evolving': [['默认', 17, 72]],
  'gemini-3.1-pro-preview': [['默认', 17, 65]],
  'deepseek-v4-pro': [['默认', 15, 59]],
  'deepseek-v4-flash': [['默认', 15, 55]],
  'minimax-m3': [['默认', 7, 42]],
};

const dimensions = [['pass3', '三次全通过'], ['pass1', '单次通过']];
export function lobeEvalScores(id) {
  if (!Object.hasOwn(results, id)) return [];
  return results[id].map(([effort, passedCases, passedRuns]) => ({
    source: 'Lobe Eval · 真实任务', url: LOBE_EVAL_URL, measuredAt: '2026-09-07', effort,
    dimensions, values: { pass3: passedCases * 100 / 30, pass1: passedRuns * 100 / 90 },
  }));
}
