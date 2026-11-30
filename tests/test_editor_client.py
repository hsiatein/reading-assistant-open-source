import unittest
from unittest.mock import AsyncMock
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from app.editor_client import install_editor_client


class EditorDiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.reading = AsyncMock()
        self.reading.history = lambda: [dict(book='one', url='/b/one/a.html#ba-resume', percent=42)]
        self.reading.outline.return_value = {'chapters': [{'chapter': 'a.html', 'title': '第一章'}], 'complete': True}
        app = FastAPI()
        books = {'one': {'id': 'one', 'title': '书一', 'upstream': 'http://private', 'secret': 'hidden'},
                 'two': {'id': 'two', 'title': '书二'}}
        def record(book):
            if book not in books: raise HTTPException(404)
            return books[book]
        install_editor_client(app, books, self.reading, record)
        self.client = TestClient(app)

    def test_catalog_preserves_resume_and_exposes_only_public_metadata(self):
        data = self.client.get('/_assist/client/catalog').json()
        self.assertEqual(data['protocol'], 1)
        self.assertEqual(data['books'][0]['url'], '/b/one/a.html#ba-resume')
        self.assertEqual(data['books'][1]['url'], '/b/two/')
        self.assertNotIn('private', str(data))
        self.assertNotIn('hidden', str(data))

    def test_outline_validates_registered_book(self):
        self.assertEqual(self.client.get('/_assist/client/outline?book=one').json()['chapters'][0]['chapter'], 'a.html')
        self.assertEqual(self.client.get('/_assist/client/outline?book=missing').status_code, 404)
