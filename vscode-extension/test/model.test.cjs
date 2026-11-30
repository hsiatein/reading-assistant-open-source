const test=require('node:test'),assert=require('node:assert/strict');
const {documentFromCells,cellData,progressChanges,endpoint}=require('../src/model');
const base={title:'习题工作台',prompt:'正上方该题',anchor:{index:3},collapsed:false};
test('native conversion preserves cell identity, runtime, stdin, source and anchors',()=>{
 const a={id:'a'.repeat(32),kind:'code',language:'pyodide',source:'print(42)',stdin:'input',folded:true,preview:false};
 const b={id:'b'.repeat(32),kind:'typst',language:'python',source:'$ x^2 $',stdin:'',folded:false,preview:true};
 const data=documentFromCells(base,[cellData(b),cellData(a)]);
 assert.deepEqual(data.cells,[b,a]);assert.deepEqual(data.anchor,base.anchor);
});
test('new Python defaults to browser and pasted duplicate cells gain distinct IDs',()=>{
 const a={kind:2,language:'python',value:'1',metadata:{ba:{id:'a'.repeat(32),language:'python'}}};
 const data=documentFromCells(base,[a,a,{kind:2,language:'python',value:'2'}],()=> 'b'.repeat(32));
 assert.equal(data.cells[0].language,'python');assert.equal(data.cells[1].id,'b'.repeat(32));assert.equal(data.cells[2].language,'pyodide');
});
test('language changes, Markdown and graph cells retain correct semantics',()=>{
 const a=cellData({id:'a'.repeat(32),kind:'code',language:'python',source:'let x=1;'});a.language='rust';
 assert.equal(documentFromCells(base,[a]).cells[0].language,'rust');
 assert.equal(documentFromCells(base,[{kind:1,language:'markdown',value:'# 答案'}]).cells[0].kind,'markdown');
 const graph={id:'c'.repeat(32),kind:'jsxgraph',language:'python',source:'{}'};
 assert.equal(documentFromCells(base,[cellData(graph)]).cells[0].kind,'jsxgraph');
});
test('progress notices preserve 10-minute cadence, upgrades and first-load silence',()=>{
 const s=(value,level=0)=>({series:[{id:'reading',value,level}]});
 assert.deepEqual(progressChanges(null,s(7200,1)),[]);assert.deepEqual(progressChanges(s(1),s(599)),[]);
 assert.equal(progressChanges(s(599),s(600))[0].upgraded,false);
 assert.equal(progressChanges(s(7199),s(7200,1))[0].upgraded,true);
 assert.deepEqual(progressChanges(s(7200,1),s(7200,1)),[]);
});
test('server configuration rejects URL credentials and non-HTTP protocols',()=>{
 assert.equal(endpoint('http://localhost:19540/'),'http://localhost:19540');
 for(const x of ['file:///C:/','http://user:secret@localhost','http://localhost/#x'])assert.throws(()=>endpoint(x));
});
