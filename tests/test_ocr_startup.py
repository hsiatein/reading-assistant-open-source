"""Readiness must include real inference warmup, not just loading model weights."""
import asyncio
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

source=Path(__file__).resolve().parents[1]/'ocr-container/server.py'
spec=importlib.util.spec_from_file_location('ocr_startup',source)
server=importlib.util.module_from_spec(spec);spec.loader.exec_module(server)


class StartupTests(unittest.IsolatedAsyncioTestCase):
    async def test_readiness_waits_for_inference_warmup_and_resets_on_exit(self):
        entered=threading.Event();release=threading.Event()
        def warm():
            entered.set()
            if not release.wait(5):raise RuntimeError('test timed out')
            return .42
        with patch.object(server,'load_model'),patch.object(server,'warm_model',side_effect=warm):
            lifecycle=server.lifespan(server.app);starting=asyncio.create_task(lifecycle.__aenter__())
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait,3))
                self.assertFalse(server.ready)
                self.assertEqual((await server.health()).status_code,503)
                release.set();await starting
                health=await server.health()
                self.assertEqual(health.status_code,200)
                self.assertEqual(json.loads(health.body)['warmup_seconds'],.42)
            finally:
                release.set();await starting;await lifecycle.__aexit__(None,None,None)
            self.assertFalse(server.ready)

    async def test_failed_warmup_never_announces_ready(self):
        with patch.object(server,'load_model'),patch.object(server,'warm_model',side_effect=RuntimeError('GPU error')):
            with self.assertRaisesRegex(RuntimeError,'GPU error'):
                async with server.lifespan(server.app):self.fail('startup should fail')
            self.assertFalse(server.ready)

    async def test_warmup_uses_a_bounded_real_image_without_populating_cache(self):
        with tempfile.TemporaryDirectory() as directory,patch.object(server,'device','cpu'),patch.object(server,'infer',return_value={'complete':False}) as infer:
            server.warm_model()
            image=infer.call_args.args[0]
            self.assertEqual(image.mode,'RGB');self.assertEqual(image.size,(256,128))
            self.assertNotEqual(image.getextrema()[0][0],255)
            self.assertEqual(infer.call_count,3)
            self.assertEqual(infer.call_args_list[0].kwargs,{'max_new_tokens':16,'max_time':300})
            self.assertEqual(infer.call_args_list[1].kwargs,{'task':'text','max_new_tokens':16,'max_time':300})
            self.assertEqual(infer.call_args.kwargs,{'task':'spotting','max_new_tokens':64,'max_time':300})
            self.assertEqual(list(Path(directory).iterdir()),[])

    async def test_compiled_warmup_finishes_capture_and_replay_before_ready(self):
        with patch.object(server,'decode_compile_config',object()),patch.object(server,'device','cpu'),patch.object(server,'infer',return_value={'complete':True}) as infer:
            server.warm_model()
            self.assertEqual(infer.call_count,5)
            self.assertTrue(all(call.kwargs=={'max_new_tokens':16,'max_time':300} for call in infer.call_args_list[:3]))
            self.assertEqual(infer.call_args_list[3].kwargs,{'task':'text','max_new_tokens':16,'max_time':300})
            self.assertEqual(infer.call_args.kwargs,{'task':'spotting','max_new_tokens':64,'max_time':300})

    async def test_decoder_shape_stays_fixed_and_oversize_does_not_compile_new_shape(self):
        config=object()
        with patch.object(server,'decode_compile_config',config):
            for tokens in (173,643,1301):
                options=server.generation_options(tokens,2048,90)
                self.assertIs(options['compile_config'],config)
                self.assertEqual(options['max_cache_len'],4096)
                self.assertEqual(options['max_new_tokens'],2048)
            large=server.generation_options(3000,2048,90)
            self.assertTrue(large['disable_compile']);self.assertNotIn('compile_config',large)
            self.assertEqual(large['max_new_tokens'],2048)
        with patch.object(server,'decode_compile_config',None):
            self.assertTrue(server.generation_options(173,2048,90)['disable_compile'])


if __name__=='__main__':unittest.main()
