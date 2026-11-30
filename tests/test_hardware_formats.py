import importlib.util,math,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('hwformats',Path(__file__).parents[1]/'hardware-runner/formats.py')
formats=importlib.util.module_from_spec(spec);spec.loader.exec_module(formats)

class HardwareFormats(unittest.TestCase):
    def test_csv_discards_nonfinite_and_keeps_endpoints(self):
        text='time,v\n'+''.join(f'{i},{i*i}\n' for i in range(6001))+'7,nan\n'
        result=formats.csv_plot(text)
        self.assertEqual(result['rows'][0],[0,0]);self.assertEqual(result['rows'][-1],[6000,36000000])
        self.assertLessEqual(len(result['rows']),2001);self.assertTrue(result['sampled'])
    def test_vcd_scope_alias_bus_unknown_and_time_units(self):
        text='''$timescale 1 ps $end
$scope module Main $end
$var wire 1 ! clk $end
$var wire 8 # data [7:0] $end
$scope module inner $end
$var wire 1 ! clock $end
$upscope $end
$upscope $end
$enddefinitions $end
#0
0!
bxxxxxxxx #
#5
1!
b00000011 #
#10
0!
'''
        r=formats.vcd_wave(text)
        self.assertEqual(r['timescale'],'1 ps');self.assertEqual(r['end'],10)
        self.assertEqual(r['signals'][0]['values'],[[0,'0'],[5,'1'],[10,'0']])
        self.assertEqual(r['signals'][2]['values'],r['signals'][0]['values'])
        self.assertEqual(r['signals'][1]['values'][0][1],'xxxxxxxx')
    def test_signal_limit_is_reported(self):
        r=formats.vcd_wave('\n'.join(f'$var wire 1 x{i} s{i} $end' for i in range(100)))
        self.assertEqual(len(r['signals']),64);self.assertTrue(r['truncated'])

if __name__=='__main__':unittest.main()
