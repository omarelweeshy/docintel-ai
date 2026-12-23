from fastapi.testclient import TestClient

from app.main import app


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
