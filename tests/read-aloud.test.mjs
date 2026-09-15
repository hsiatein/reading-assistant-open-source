import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
const sandbox = { module: { exports: {} } };
runInNewContext(readFileSync(new URL('../app/read-aloud.js', import.meta.url), 'utf8'), sandbox);
const { wordStart, sentenceRanges, sentenceStart, chunkEnd, speechText } = sandbox.module.exports;

test('Chinese starts at the clicked character; English starts at the whole word', () => {
  assert.equal(wordStart('今天投入货币', 2), 2);
  assert.equal(wordStart('买入 investment 股票', 8), 3);
  assert.equal(wordStart("an investor’s assets", 8), 3);
  assert.equal(wordStart('a😀b', 2), 1);
});
test('long paragraphs split into short utterances without losing text', () => {
  const text = '投资要求我们判断风险，同时理解预期收益。'.repeat(50);
  let i = 0, result = '';
  while (i < text.length) { const end = chunkEnd(text, i); assert.ok(end > i && end - i <= 110); result += text.slice(i, end); i = end; }
  assert.equal(result, text);
});
test('normalizes percentages, grouping, years and financial initialisms', () => {
  assert.equal(speechText('2018 年收益为 5.25%，本金 1,000。CFA 与 ETF。'), '二零一八年收益为 百分之5.25，本金 1000。C F A 与 E T F。');
  assert.equal(speechText('C$100'), '100加元');
  assert.equal(speechText('US$100'), '100美元');
  assert.equal(speechText('C$100 与 US$200'), '100加元 与 200美元');
  assert.equal(speechText('$100 与 $200'), '100元 与 200元');
});
test('fallback math is announced rather than reading TeX commands', () => {
  const spoken = speechText('看 $r_f$ 和 \\(x^2\\)，以及 $$a+b$$。');
  assert.ok(!spoken.includes('r_f') && !spoken.includes('x^2') && !spoken.includes('a+b'));
  assert.ok(spoken.includes('公式'));
});

test('short sentences, decimals and closing quotes retain precise source ranges', () => {
  const text = '好。收益 3.14 元！“继续吗？”下一句。';
  const chunks = sentenceRanges(text).map(r=>text.slice(r.start,r.end));
  assert.equal(JSON.stringify(chunks), JSON.stringify(['好。','收益 3.14 元！','“继续吗？”','下一句。']));
  assert.equal(sentenceStart(text,8),2);
  assert.equal(sentenceStart(text,text.indexOf('继续')),text.indexOf('“'));
  assert.equal(sentenceRanges('一条句子在源码里\n换行，但仍然必须读完整。').length,1);
});
test('exceptionally long sentences split only at clause boundaries and never truncate', () => {
  const text = ('这是一个分句，').repeat(100)+'结束。';
  const ranges = sentenceRanges(text);
  assert.equal(ranges.map(r=>text.slice(r.start,r.end)).join(''),text);
  for (const r of ranges) assert.ok(r.end-r.start<=450);
  assert.equal(sentenceRanges('字'.repeat(600)).length,1);
});
