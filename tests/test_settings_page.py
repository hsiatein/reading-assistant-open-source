import unittest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.settings_page import install_settings_page, ASSETS
from app.reading_library import render_library


class SettingsPageTests(unittest.TestCase):
    def test_standalone_page_and_only_explicit_assets(self):
        app = FastAPI()
        install_settings_page(app)
        with TestClient(app) as client:
            page = client.get('/settings')
            self.assertEqual(page.status_code, 200)
            self.assertEqual(page.headers['cache-control'], 'no-store')
            self.assertIn('id="ai-features"', page.text)
            self.assertIn('id="ba-ai-settings"', page.text)
            self.assertNotIn('book-assistant-context', page.text)
            for asset in ASSETS:
                self.assertEqual(client.get('/_assist/assets/settings/' + asset).status_code, 200)
            self.assertEqual(client.get('/_assist/assets/settings/main.py').status_code, 404)

    def test_library_shares_navigation(self):
        page = render_library([], [])
        for destination in ['/', '/achievements', '/settings']:
            self.assertIn('class="ba-site-link" href="' + destination + '"', page)
