import io,json,math,shutil,struct,tempfile,unittest,wave
from pathlib import Path
from voice.server import Voice,wav_seconds
from voice.start import engine_config

def sample_audio():
    output=io.BytesIO()
    with wave.open(output,'wb') as w:
        w.setnchannels(1);w.setsampwidth(2);w.setframerate(24000)
        w.writeframes(b''.join(struct.pack('<h',int(4000*math.sin(i*2*math.pi*440/24000))) for i in range(12000)))
    return output.getvalue()

@unittest.skipUnless(shutil.which('ffmpeg'),'FFmpeg required for real WAV conversion')
class VoiceTests(unittest.TestCase):
    def test_reference_payload_format_cache_and_profile_changes(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);(root/'gpt.ckpt').write_bytes(b'test weights');(root/'sovits.pth').write_bytes(b'test weights');(root/'reference.wav').write_bytes(sample_audio())
            profile={'name':'Example','model_root':temp,'gpt_weights':'gpt.ckpt','sovits_weights':'sovits.pth','reference':'reference.wav','prompt_text':'Example reference.','prompt_lang':'en','version':'v2','device':'cpu','is_half':False,'bert_base_path':'.','cnhuhbert_base_path':'.','inference':{'text_lang':'zh','temperature':.8}}
            path=root/'profile.json';path.write_text(json.dumps(profile));calls=[]
            class Opener:
                def open(self,request,timeout):calls.append(json.loads(request.data));return io.BytesIO(sample_audio())
            voice=Voice(path,'http://engine.test',root/'cache');voice.opener=Opener()
            audio,hit=voice.render('完整的一句话。');self.assertFalse(hit);self.assertAlmostEqual(wav_seconds(audio),.5)
            self.assertEqual(calls[0]['prompt_text'],profile['prompt_text']);self.assertEqual(calls[0]['ref_audio_path'],str(root/'reference.wav'));self.assertFalse(calls[0]['streaming_mode'])
            again,hit=voice.render('完整的一句话。');self.assertTrue(hit);self.assertEqual(again,audio);self.assertEqual(len(calls),1)
            profile['inference']['temperature']=.9;path.write_text(json.dumps(profile));changed=Voice(path,'http://engine.test',root/'cache');self.assertNotEqual(voice.fingerprint,changed.fingerprint)
            self.assertEqual(engine_config(profile)['custom']['device'],'cpu')
            with self.assertRaises(ValueError):voice.render('x'*501)
