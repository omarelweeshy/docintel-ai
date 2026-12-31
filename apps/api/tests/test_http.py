import pytest
from fastapi.testclient import TestClient

from app.main import app, settings


def test_health_config_and_request_id():
    with TestClient(app, base_url="http://localhost") as client:
        response = client.get("/health")
        assert response.status_code == 200
        assert response.headers["x-request-id"]
        assert response.json() == {"status": "ok"}
        assert "openai_api_key" not in client.get("/config").text


def test_validation_does_not_echo_question():
    with TestClient(app, base_url="http://localhost") as client:
        response = client.post("/chat", json={"question": "sensitive-test-content"})
        assert response.status_code == 422
        assert "sensitive-test-content" not in response.text


def test_openapi_is_generated():
    with TestClient(app, base_url="http://localhost") as client:
        spec = client.get("/openapi.json").json()
        assert "/documents" in spec["paths"]
        assert "/chat" in spec["paths"]


def test_other_host_names_are_refused() -> None:
    # A page on evil.example that points its name at 127.0.0.1 sends its own Host header.
    with TestClient(app, base_url="http://evil.example") as client:
        assert client.get("/health").status_code == 400


@pytest.mark.parametrize("origin", ["https://evil.example", "null", "http://localhost:3001"])
def test_changes_from_other_sites_are_refused(origin: str) -> None:
    # A form on another page can post here without asking. CORS only hides the answer from it.
    with TestClient(app, base_url="http://localhost") as client:
        form = {"data": {"workspace_id": "x"}, "files": {"file": ("a.txt", b"text", "text/plain")}}
        response = client.post("/documents", headers={"Origin": origin}, **form)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "origin_not_allowed"
        assert response.headers["x-request-id"] == response.json()["error"]["request_id"]


@pytest.mark.parametrize(
    "headers",
    [
        {},  # curl and other programs
        {"Origin": settings.cors_origins[0]},  # the web app
        {"Origin": "http://localhost:8000", "Host": "localhost:8000"},  # the API's own /docs page
    ],
)
def test_changes_from_the_app_are_accepted(headers: dict[str, str]) -> None:
    with TestClient(app, base_url="http://localhost") as client:
        response = client.post("/workspaces", json={"name": " "}, headers=headers)
        assert response.status_code == 422  # reached validation


def test_every_error_has_the_same_shape() -> None:
    with TestClient(app, base_url="http://localhost") as client:
        missing = client.get("/no-such-page")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "not_found"
        wrong = client.put("/workspaces")
        assert wrong.status_code == 405 and wrong.headers["allow"]
        assert wrong.json()["error"]["code"] == "method_not_allowed"
        large = client.post("/chat", content=b"x" * (22 * 1024 * 1024))
        assert large.status_code == 413
        assert large.json()["error"]["code"] == "request_too_large"


def test_config_says_whether_scans_can_be_read() -> None:
    with TestClient(app, base_url="http://localhost") as client:
        assert isinstance(client.get("/config").json()["reads_scans"], bool)
