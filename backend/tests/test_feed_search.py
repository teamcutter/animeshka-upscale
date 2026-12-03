"""Feed filters run before pagination, across every user's published jobs."""

from fastapi.testclient import TestClient

from tests.conftest import make_png
from tests.test_feed import new_user


def publish(client: TestClient, description: str, mode: str = "2k") -> dict:
    uploaded = client.post(
        "/api/upscale",
        files={"file": ("frame.png", make_png(), "image/png")},
        data={"mode": mode},
    )
    assert uploaded.status_code == 202, uploaded.text
    job_id = uploaded.json()["id"]
    response = client.post(f"/api/jobs/{job_id}/publish", json={"description": description})
    assert response.status_code == 200, response.text
    return response.json()


def test_search_finds_older_posts_and_preserves_filtered_pages(client: TestClient) -> None:
    expected = [publish(client, f"Sunset {index} #anime")["post_id"] for index in range(3)]
    for index in range(13):
        publish(client, f"New unrelated work {index}")

    unfiltered = client.get("/api/feed", params={"limit": 12}).json()
    assert not set(expected) & {item["id"] for item in unfiltered["items"]}
    new_user(client, "viewer@example.com", "Viewer")
    seen, cursor = [], None
    while True:
        params = {"q": "SUNSET", "tag": "anime", "limit": 2}
        if cursor:
            params["cursor"] = cursor
        response = client.get("/api/feed", params=params)
        assert response.status_code == 200, response.text
        page = response.json()
        seen.extend(item["id"] for item in page["items"])
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert seen == list(reversed(expected))


def test_search_combines_author_description_and_exact_tags(client: TestClient) -> None:
    new_user(client, "alice@example.com", "Alice")
    wanted = publish(client, "Sunset #anime #art")["post_id"]
    publish(client, "Sunset #animals #art")
    new_user(client, "bob@example.com", "Bob")
    publish(client, "Sunset #anime #art")

    response = client.get("/api/feed", params={"q": "alice SUNSET", "tag": ["anime", "art"]})
    assert [item["id"] for item in response.json()["items"]] == [wanted]


def test_search_supports_cyrillic_and_literal_wildcards(client: TestClient) -> None:
    wanted = publish(client, "Ночной ТОКИО 100% #аниме")["post_id"]
    publish(client, "100 other frames")
    for query in ("ночной токио", "100%"):
        response = client.get("/api/feed", params={"q": query})
        assert [item["id"] for item in response.json()["items"]] == [wanted]
    assert client.get("/api/feed", params={"q": "_"}).json()["items"] == []


def test_resolution_filter_does_not_require_an_authored_tag(client: TestClient) -> None:
    wanted = publish(client, "No hashtags", mode="4k")["post_id"]
    publish(client, "Caption says #4k but job is 2k")
    response = client.get("/api/feed", params={"mode": "4k", "kind": "image"})
    assert [item["id"] for item in response.json()["items"]] == [wanted]
    assert client.get("/api/feed", params={"kind": "video"}).json()["items"] == []


def test_invalid_search_filters(client: TestClient) -> None:
    for params in ({"q": "x" * 201}, {"mode": "8k"}, {"kind": "audio"}):
        assert client.get("/api/feed", params=params).status_code == 422
