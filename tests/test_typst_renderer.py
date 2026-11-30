import base64
from pathlib import Path
import shutil
import struct
import tempfile
import unittest
import zlib
from renderer.typst_render import compile_document


@unittest.skipUnless(shutil.which('typst'),'Typst worker image required')
class TypstRendererTests(unittest.TestCase):
    def render(self,source,images=None):
        with tempfile.TemporaryDirectory() as folder:
            return compile_document(Path(folder),{'source':source,'images':images or {}})

    def test_chinese_equations_tables_and_multiple_pages(self):
        result=self.render('= 中文推导\n$ sum_(i=1)^n i = (n(n+1))/2 $\n#table(columns: 2, [变量], [值], [$n$], [10])\n#pagebreak()\n第二页')
        self.assertEqual(len(result['pages']),2);self.assertTrue(all('<svg' in p for p in result['pages']))
        self.assertEqual(result['warnings'],'')

    def test_uploaded_png_is_in_the_document_root(self):
        def chunk(name,value):return struct.pack('!I',len(value))+name+value+struct.pack('!I',zlib.crc32(name+value))
        png=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('!2I5B',1,1,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b'\x00\xff\x00\x00'))+chunk(b'IEND',b'')
        result=self.render('#image("/_assist/images/'+ 'a'*32+'", width: 20pt)',{'a'*32:base64.b64encode(png).decode()})
        self.assertIn('<image',result['pages'][0])

    def test_source_errors_retain_answer_line_numbers(self):
        with self.assertRaisesRegex(ValueError,r'answer.typ:2:'):self.render('第一行\n#unknown-function()')

    def test_compiler_cannot_read_parent_request_or_host_file(self):
        for source in ['#read("../request.json")','#read("/etc/passwd")']:
            with self.subTest(source=source),self.assertRaises(ValueError):self.render(source)

    def test_excessive_page_count_is_rejected(self):
        with self.assertRaisesRegex(ValueError,'12 页'):self.render('#for i in range(13) { [第 #i 页]; pagebreak(weak: true) }')


if __name__=='__main__':unittest.main()
