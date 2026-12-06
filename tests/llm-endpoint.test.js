// The coach's model endpoint: OpenAI by default, any OpenAI-compatible server (e.g. Ollama) when OPENAI_BASE_URL is set.
// Offline: a child process loads server.js only to read the resolved values; no model is contacted.
const { execFileSync } = require('child_process');
const path = require('path');
const { suite } = require('./lib/t');

const t = suite('llm-endpoint');

const probe = "const s=require('./server.js');console.log(JSON.stringify({base:s.OPENAI_BASE_URL,url:s.OPENAI_CHAT_URL,key:s.OPENAI_KEY}));process.exit(0)";
function resolve(extra) {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DEEPGRAM_API_KEY: 'x', SUPABASE_URL: 'http://x', SUPABASE_KEY: 'x', ...extra };
  const out = execFileSync(process.execPath, ['-e', probe], { cwd: path.join(__dirname, '..'), env, encoding: 'utf8' });
  return JSON.parse(out.trim().split('\n').pop());
}

t.group('default is OpenAI');
// An empty value stops server.js reading the real .env for that name, so the result never depends on the developer's keys.
const d = resolve({ OPENAI_API_KEY: 'k', OPENAI_BASE_URL: '' });
t.eq('chat url', d.url, 'https://api.openai.com/v1/chat/completions');
t.eq('key passes through', d.key, 'k');

t.group('base url redirects every call');
const o = resolve({ OPENAI_API_KEY: '', OPENAI_BASE_URL: 'http://localhost:11434/v1/' });
t.eq('trailing slash removed', o.base, 'http://localhost:11434/v1');
t.eq('chat url', o.url, 'http://localhost:11434/v1/chat/completions');
t.eq('no key needed for a local server', o.key, 'local');

module.exports = t.report();
