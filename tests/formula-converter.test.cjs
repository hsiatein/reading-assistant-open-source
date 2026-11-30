const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'../app');
function convert(latex){let result;const self={postMessage:r=>result=r},ctx=vm.createContext({self,window:self,importScripts:()=>vm.runInContext(fs.readFileSync(path.join(root,'vendor/formula-converter/tex2typst-0.6.2.min.js'),'utf8'),ctx)});vm.runInContext(fs.readFileSync(path.join(root,'formula-converter-worker.js'),'utf8'),ctx);self.onmessage({data:{id:1,latex}});return result;}
test('real parser handles fractions, Greek, integrals, matrices, cases, and aligned equations',()=>{
 const examples=[
  [String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`,/sqrt\(b\^2 - 4 a c\)/],
  [String.raw`\int_{-\infty}^{\infty} e^{-x^2}\,dx=\sqrt{\pi}`,/integral_\(-infinity\)\^infinity/],
  [String.raw`\sum_{n=1}^{\infty}\frac{1}{n^2}=\frac{\pi^2}{6}`,/sum_\(n = 1\)\^infinity/],
  [String.raw`\nabla_\theta L=\frac{1}{N}\sum_{i=1}^{N}\nabla_\theta\ell_i`,/nabla_theta/],
  [String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`,/mat\(a, b; c, d\)/],
  [String.raw`\begin{cases}x&x>0\\-x&x\le 0\end{cases}`,/cases\(x & quad x > 0, -x & quad x <= 0\)/],
  [String.raw`\begin{aligned}h_t&=\tanh(W_{xh}x_t+W_{hh}h_{t-1}+b_h)\\ y_t&=W_{hy}h_t+b_y\end{aligned}`,/op\("tanh"\)/]
 ];
 for(const [latex,expected] of examples){const result=convert(latex);assert.equal(result.error,undefined,latex+': '+result.error);assert.match(result.typst,expected);assert.ok(result.typst.startsWith('$ ')&&result.typst.endsWith(' $'));}
});
test('math wrappers are stripped once; unknown macros and overlarge input fail explicitly',()=>{
 for(const source of ['x^2','$x^2$','$$x^2$$',String.raw`\(x^2\)`,String.raw`\[x^2\]`])assert.equal(convert(source).typst,'$ x^2 $');
 assert.equal(convert('  ').typst,'');
 assert.match(convert(String.raw`\notARealMacro{x}`).error,/Unknown token/);
 assert.match(convert('x'.repeat(24001)).error,/过长/);
 assert.ok(convert(String.raw`\frac{`).error);
});

test('OCR trailing row terminators keep nested matrix cells without an invalid Typst break',()=>{
 const latex=String.raw`\begin{array}{c}A^{-1}=\displaystyle\frac{1}{ad-bc}\left(\begin{matrix}d&-b\\ -c&a\end{matrix}\right)\\ \end{array}`;
 const output=convert(latex);
 assert.equal(output.error,undefined);
 assert.match(output.typst,/mat\(delim: #none, d, -b; -c, a\)/);
 assert.doesNotMatch(output.typst,/\\/);
 const rows=convert(String.raw`\begin{aligned}x&=1\\y&=2\\\end{aligned}`);
 assert.equal(rows.error,undefined);assert.match(rows.typst,/x &= 1 \\ y &= 2/);
});
