// text.js — the tokenizer shared by the server and retrieval.js, so both rank on the same words.
// Extracted from server.js unchanged.
'use strict';

const STOPWORDS = new Set(['the','a','an','is','it','to','of','for','on','we','you','they','and','or','too','my','your','with','that','this','not','have','has','be','are','was','im','ive','dont','need','about','just','really']);
const kwTokens = (s) => (String(s || '').toLowerCase().match(/[a-z]+/g) || []).filter(w => w.length > 2 && !STOPWORDS.has(w));
const objKey = (s) => kwTokens(s).slice(0, 4).join(' ');

module.exports = { STOPWORDS, kwTokens, objKey };
