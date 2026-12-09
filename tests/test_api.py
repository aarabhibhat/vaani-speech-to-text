import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main


class TranscriptionApiTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "test.db"
        self.path_patch = patch.object(main, "DATABASE_PATH", self.db_path)
        self.path_patch.start()
        self.client = TestClient(main.app)
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.path_patch.stop()
        self.temp_dir.cleanup()

    def test_create_list_update_delete_transcription(self):
        created = self.client.post(
            "/api/transcriptions",
            json={"text": "नमस्ते, hello there", "language": "auto"},
        )
        self.assertEqual(created.status_code, 201)
        entry = created.json()
        self.assertEqual(entry["title"], "नमस्ते, hello there")
        self.assertEqual(entry["text"], "नमस्ते, hello there")

        listed = self.client.get("/api/transcriptions?q=hello")
        self.assertEqual([row["id"] for row in listed.json()], [entry["id"]])
        self.assertEqual(self.client.get("/api/transcriptions?q=missing").json(), [])

        updated = self.client.put(
            f"/api/transcriptions/{entry['id']}",
            json={"title": "Updated title", "text": "Updated transcript"},
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["title"], "Updated title")
        self.assertEqual(updated.json()["text"], "Updated transcript")

        deleted = self.client.delete(f"/api/transcriptions/{entry['id']}")
        self.assertEqual(deleted.status_code, 204)
        self.assertEqual(self.client.get("/api/transcriptions").json(), [])

    def test_rejects_blank_transcript_and_missing_record(self):
        blank = self.client.post("/api/transcriptions", json={"text": "   "})
        self.assertEqual(blank.status_code, 422)

        missing_update = self.client.put(
            "/api/transcriptions/999",
            json={"title": "Title", "text": "Transcript"},
        )
        self.assertEqual(missing_update.status_code, 404)
        missing_delete = self.client.delete("/api/transcriptions/999")
        self.assertEqual(missing_delete.status_code, 404)

    def test_health_endpoint(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "ok")


if __name__ == "__main__":
    unittest.main()
