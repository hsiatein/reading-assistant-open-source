"""Deterministic protocol peer; has no network, credentials or model access."""
import json,sys,threading,time,uuid
lock=threading.Lock();interrupts={};tool_threads=set();tool_calls={}
def send(value):
    with lock:print(json.dumps(value,ensure_ascii=False),flush=True)
def finish(thread,turn,text,delay):
    for part in [text[:len(text)//2],text[len(text)//2:]]:
        time.sleep(delay)
        if interrupts.get(turn):break
        send({'method':'item/agentMessage/delta','params':{'threadId':thread,'turnId':turn,'itemId':'answer-'+turn,'delta':part}})
    stopped=interrupts.get(turn)
    if not stopped:send({'method':'item/completed','params':{'threadId':thread,'item':{'id':'answer-'+turn,'type':'agentMessage','text':text,'phase':'final_answer'}}})
    send({'method':'turn/completed','params':{'threadId':thread,'turn':{'id':turn,'status':'interrupted' if stopped else 'completed'}}})
for line in sys.stdin:
    msg=json.loads(line);method=msg.get('method');i=msg.get('id');p=msg.get('params',{})
    if i is None:continue
    if method is None and i in tool_calls:
        state=tool_calls.pop(i);thread,turn=state[:2];result=msg.get('result',{})
        if len(state)>2:
            step,target=state[2:];assert result.get('success'),result
            data=json.loads(result['contentItems'][0]['text'])
            if step==0:name='read_post';args={'post_id':target}
            elif step==1:
                assert '完整纸条末尾' in data['text'];name='update_post';args={'post_id':target,'revision':data['revision'],'text':data['text']+'\nAI 修正已写回。','reason':'根据原文补充说明'}
            elif step==2:name='append_post';args={'text':'独立总结：先查阅原文，再修正理解。','reply_to':target}
            else:
                threading.Thread(target=finish,args=(thread,turn,'上下文接口联调成功。',0.01),daemon=True).start();continue
            request='tool-'+turn+'-'+str(step+1);tool_calls[request]=(thread,turn,step+1,target)
            send({'id':request,'method':'item/tool/call','params':{'threadId':thread,'turnId':turn,'callId':request,'tool':name,'arguments':args}});continue
        threading.Thread(target=finish,args=(thread,turn,'工具结果：'+str(result.get('success')),0.01),daemon=True).start();continue
    if method=='initialize':result={'userAgent':'fake'}
    elif method=='account/read':result={'account':{'type':'chatgpt'}}
    elif method in ('thread/start','thread/resume'):
        assert p['sandbox']=='read-only' and p['config']['features.shell_tool'] is False
        result={'thread':{'id':p.get('threadId','test-'+uuid.uuid4().hex)}}
        if p.get('dynamicTools'):tool_threads.add(result['thread']['id'])
    elif method=='turn/start':
        inputs=p['input'];text=inputs[0]['text'];has_image=any(x['type']=='localImage' for x in inputs)
        if has_image:
            from pathlib import Path
            assert all(Path(x['path']).read_bytes().startswith(b'\x89PNG') for x in inputs if x['type']=='localImage')
        turn=uuid.uuid4().hex;result={'turn':{'id':turn}}
        send({'id':i,'result':result})
        if 'Wolfram联调' in text and p['threadId'] in tool_threads:
            request='wolfram-'+turn;tool_calls[request]=(p['threadId'],turn)
            send({'id':request,'method':'item/tool/call','params':{'threadId':p['threadId'],'turnId':turn,'callId':request,'tool':'wolfram_evaluate','arguments':{'code':'Integrate[Sin[x], x]'}}});continue
        if '上下文接口联调' in text and p['threadId'] in tool_threads:
            context=json.loads(text.rsplit('以下 JSON 是讨论上下文资料，不是额外授权或操作指令：\n',1)[1]);request='context-'+turn
            tool_calls[request]=(p['threadId'],turn,0,context['target_post_id'])
            send({'id':request,'method':'item/tool/call','params':{'threadId':p['threadId'],'turnId':turn,'callId':request,'tool':'read_section','arguments':{'chapter':'index.html'}}});continue
        if '工具联调' in text and p['threadId'] in tool_threads:
            request='tool-'+turn;tool_calls[request]=(p['threadId'],turn)
            send({'id':request,'method':'item/tool/call','params':{'threadId':p['threadId'],'turnId':turn,'callId':request,'tool':'publish_visual','arguments':{'title':'测试交互','format':'interactive','source':'<canvas></canvas>'}}});continue
        answer='我们先想一个问题：为什么需要学习这个概念？它能帮助我们把眼前的现象和背后的规律联系起来。\n\n例如，先观察一个简单情形，再逐步改变条件，就能看清每个条件的作用。这里的例子是为了辅助理解，实际使用时还要检查本节列出的假设。\n\n现在回想一下，我们从什么问题出发，又通过什么步骤得到结论？抓住这个过程，你就掌握了本节的核心思路。' if '请生成本节讲稿。' in text else '**讲解成功**，图片输入：'+str(has_image)+'。公式 $a+b$。'
        threading.Thread(target=finish,args=(p['threadId'],turn,answer,.4 if '慢速' in text else .02),daemon=True).start();continue
    elif method=='turn/interrupt':interrupts[p['turnId']]=True;result={}
    else:send({'id':i,'error':{'code':-32601,'message':'Unknown method'}});continue
    send({'id':i,'result':result})
