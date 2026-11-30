import asyncio
import os
import unittest
from unittest.mock import patch
from fastapi import HTTPException
from app.code_capabilities import CodeCapabilities


class CapabilityTests(unittest.IsolatedAsyncioTestCase):
    async def test_unconfigured_pc_leaves_only_browser_available(self):
        with patch.dict(os.environ, {}, clear=True), patch('app.code_capabilities.PythonRunner.request') as request:
            result=(await CodeCapabilities().get())['languages']
        request.assert_not_called()
        self.assertEqual([k for k,v in result.items() if v['ready']],['typescript','javascript','pyodide','c','cpp','rustwasm'])

    async def test_probes_are_parallel_cached_and_never_execute_code(self):
        calls=[]
        async def request(runner,method,path):
            calls.append((runner.language,method,path));await asyncio.sleep(.01)
            if runner.language=='rust':raise HTTPException(503,'offline')
            return {'ready':runner.language!='wolfram'}
        env={n.upper()+'_RUNNER_URL':'http://pc/'+n for n in ['python','julia','rust','wolfram','hardware']}
        with patch.dict(os.environ,env,clear=True),patch('app.code_capabilities.PythonRunner.request',request):
            service=CodeCapabilities();first,second=await asyncio.gather(service.get(),service.get())
        self.assertEqual(first,second);self.assertEqual(len(calls),5)
        self.assertTrue(all(method=='GET' and path=='/healthz' for _,method,path in calls))
        self.assertTrue(first['languages']['python']['ready']);self.assertFalse(first['languages']['rust']['ready'])
        self.assertFalse(first['languages']['wolfram']['ready']);self.assertTrue(first['languages']['circuitjs']['ready'])

    async def test_expired_probe_recovers_after_service_returns(self):
        service=CodeCapabilities()
        with patch.object(service,'probe',return_value={'ready':False,'detail':'offline'}):await service.get()
        service.expires=0
        with patch.object(service,'probe',return_value={'ready':True,'detail':'online'}):result=await service.get()
        self.assertTrue(result['languages']['python']['ready'])
