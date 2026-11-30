"""Optional inference optimizations for the fixed-profile reading service.

Loaded by the container wrapper; the user's upstream/model directory is read-only.
"""
import torch


def install_basic(tts, *, keep_allocator=True, speaker_cache=True, weight_norm=True):
    changed={'keep_allocator':keep_allocator,'speaker_cache':speaker_cache,'weight_norm':0}
    if keep_allocator:
        # Model tensors stay resident. Temporary tensors are released normally;
        # retaining the allocator's free blocks avoids cudaFree and gc per request.
        tts.empty_cache=lambda: None
    if speaker_cache:
        original=tts.sv_model.compute_embedding3
        cache=[]
        def embedding(wav):
            for item,version,result in cache:
                if item is wav and version==wav._version:return result
            result=original(wav)
            if len(cache)>=4:cache.pop(0)
            cache.append((wav,wav._version,result))
            return result
        tts.sv_model.compute_embedding3=embedding
    if weight_norm:
        for module in tts.vits_model.modules():
            if hasattr(module,'weight_g') and hasattr(module,'weight_v'):
                torch.nn.utils.remove_weight_norm(module)
                changed['weight_norm']+=1
    return changed


def install_bert_features(tts):
    """GPT-SoVITS consumes layer 22, not the final layers or masked-LM logits."""
    pre=tts.text_preprocessor
    model=pre.bert_model
    if not hasattr(model,'bert') or len(model.bert.encoder.layer)!=24:
        return False
    backbone=model.bert
    backbone.encoder.layer=torch.nn.ModuleList(list(backbone.encoder.layer)[:-2])
    @torch.no_grad()
    def feature(text,word2ph):
        assert len(word2ph)==len(text)
        inputs={k:v.to(pre.device) for k,v in pre.tokenizer(text,return_tensors='pt').items()}
        hidden=backbone(**inputs,return_dict=True).last_hidden_state[0,1:-1]
        indices=torch.tensor([i for i,n in enumerate(word2ph) for _ in range(n)],device=hidden.device)
        return hidden.index_select(0,indices).T
    pre.get_bert_feature=feature
    return True
