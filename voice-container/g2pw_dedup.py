"""Share identical sentence encodings across G2PW polyphone queries.

Only graph wiring changes: weights, FP32 precision and character-specific heads
are retained. The derived ONNX is generated locally from the user's model.
"""
from pathlib import Path


def install(model_path,cache_dir,threads=4):
    import hashlib,json,os
    import onnxruntime as ort
    from text.chinese2 import g2pw
    source=Path(model_path)
    with source.open('rb') as stream:digest=hashlib.file_digest(stream,'sha256').hexdigest()
    target=Path(cache_dir)/('g2pw-dedup-v1-'+digest+'.onnx')
    if not target.is_file():
        temp=target.with_suffix('.part.onnx')
        transform(source,temp);os.replace(temp,target)
    options=ort.SessionOptions()
    options.graph_optimization_level=ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.execution_mode=ort.ExecutionMode.ORT_SEQUENTIAL
    options.intra_op_num_threads=threads
    options.add_session_config_entry('session.intra_op.allow_spinning','0')
    g2pw._g2pw.session_g2pW=ort.InferenceSession(str(target),sess_options=options,providers=['CPUExecutionProvider'])
    return {'source_sha256':digest,'threads':threads,'precision':'FP32','rewrite':'sentence-dedup-v1'}


def transform(source,destination):
    import onnx
    from onnx import helper
    model=onnx.load(str(source))
    nodes=list(model.graph.node)
    inputs=('input_ids','token_type_ids','attention_mask')
    last=[i for i,n in enumerate(nodes) if any(v.endswith('.output.LayerNorm.bias') and v.startswith('bert.encoder.layer.') for v in n.input)]
    if not last:raise ValueError('Unsupported G2PW encoder graph')
    end=last[-1]
    if nodes[end].op_type!='Add' or len(nodes[end].output)!=1:raise ValueError('Unsupported G2PW encoder output')
    external={i.name for i in model.graph.input}
    if any(v in external-set(inputs) for n in nodes[:end+1] for v in n.input):
        raise ValueError('G2PW encoder depends on query-specific inputs')
    prefix='reading_dedup_'
    if any(v.startswith(prefix) for n in nodes for v in [*n.input,*n.output]):
        raise ValueError('Already rewritten')
    pre=[helper.make_node('Concat',list(inputs),[prefix+'key'],axis=1),
         helper.make_node('Unique',[prefix+'key'],[prefix+'rows',prefix+'indices',prefix+'inverse',prefix+'counts'],axis=0,sorted=0)]
    for name in inputs:
        pre.append(helper.make_node('Gather',[name,prefix+'indices'],[prefix+name],axis=0))
    for node in nodes[:end+1]:
        for i,name in enumerate(node.input):
            if name in inputs:node.input[i]=prefix+name
    output=nodes[end].output[0]
    nodes[end].output[0]=prefix+'hidden'
    restore=helper.make_node('Gather',[prefix+'hidden',prefix+'inverse'],[output],axis=0)
    del model.graph.node[:]
    model.graph.node.extend([*pre,*nodes[:end+1],restore,*nodes[end+1:]])
    onnx.checker.check_model(model)
    destination=Path(destination);destination.parent.mkdir(parents=True,exist_ok=True)
    onnx.save(model,str(destination))
    return {'encoder_end':end,'nodes':len(model.graph.node),'bytes':destination.stat().st_size}


if __name__=='__main__':
    import argparse,json
    p=argparse.ArgumentParser();p.add_argument('source');p.add_argument('destination');a=p.parse_args()
    print(json.dumps(transform(a.source,a.destination)))
