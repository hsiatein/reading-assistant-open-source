"""Small, read-only discovery API for the VS Code frontend."""
from urllib.parse import quote


def install_editor_client(app, books, reading, book_record):
    @app.get('/_assist/client/catalog')
    async def catalog():
        positions = {r['book']: r for r in reading.history()}
        return {'protocol': 1, 'books': [
            {'id': b['id'], 'title': b['title'],
             'url': positions[b['id']]['url'] if b['id'] in positions else '/b/' + quote(b['id'], safe='') + '/',
             'position': positions.get(b['id'])}
            for b in books.values()]}

    @app.get('/_assist/client/outline')
    async def outline(book: str):
        book_record(book)
        return await reading.outline(book, 'index.html')
