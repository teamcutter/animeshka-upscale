from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.responses import FileResponse

from src.features.auth.api.deps import CurrentUser
from src.features.feed.api.schemas import (
    CommentPageResponse,
    CommentRequest,
    CommentResponse,
    DescriptionRequest,
    FeedItemResponse,
    FeedPageResponse,
    SearchPageResponse,
    TagResponse,
)
from src.features.feed.service import FeedService
from src.features.upscale.api.schemas import JobResponse
from src.features.upscale.domain import FileRole, MediaKind, Mode

router = APIRouter(prefix="/api", tags=["feed"])


def get_feed_service(request: Request) -> FeedService:
    return request.app.state.container.feed_service


Service = Annotated[FeedService, Depends(get_feed_service)]
Limit = Annotated[int, Query(ge=1, le=50)]
CursorParam = Annotated[str | None, Query(max_length=64)]


@router.post("/jobs/{job_id}/publish", response_model=JobResponse)
def publish_job(
    job_id: UUID, user: CurrentUser, service: Service, body: DescriptionRequest | None = None
) -> JobResponse:
    """Share any finished job of mine, image or video, new or old (409 if not done yet).

    The body is optional: `{"description": "Закат #аниме #4k"}`; its hashtags become tags.
    On an already published job a given description replaces the old one.
    """
    description = body.description if body else None
    return JobResponse.from_job(service.publish(job_id, user.id, description))


@router.delete("/jobs/{job_id}/publish", response_model=JobResponse)
def unpublish_job(job_id: UUID, user: CurrentUser, service: Service) -> JobResponse:
    """Remove my job from the feed together with its likes and comments; the job stays."""
    return JobResponse.from_job(service.unpublish(job_id, user.id))


@router.get("/feed", response_model=FeedPageResponse)
def get_feed(
    user: CurrentUser,
    service: Service,
    limit: Limit = 20,
    cursor: CursorParam = None,
    tag: Annotated[list[str] | None, Query(max_length=10)] = None,
    q: Annotated[str, Query(max_length=200)] = "",
    mode: Mode | None = None,
    kind: MediaKind | None = None,
) -> FeedPageResponse:
    """Published works of all users, newest first.

    Search by hashtag: `?tag=аниме` (with or without '#'); several `tag` = posts with all of them.
    `q` searches words in descriptions and author names; `mode` and `kind` filter jobs.
    """
    page = service.page(
        user.id, limit=limit, cursor=cursor, tags=tag, query=q, mode=mode, kind=kind
    )
    return FeedPageResponse.from_page(page, user.id)


# Declared before /feed/{post_id}, otherwise "search" would be taken for a post id.
@router.get("/feed/search", response_model=SearchPageResponse)
def search_feed(
    user: CurrentUser,
    service: Service,
    q: Annotated[str, Query(max_length=200)] = "",
    kind: MediaKind | None = None,
    mode: Mode | None = None,
    author: Annotated[str | None, Query(max_length=64)] = None,
    limit: Limit = 20,
    cursor: Annotated[str | None, Query(max_length=80)] = None,
) -> SearchPageResponse:
    """Extended search in descriptions and hashtags.

    - `q=арбуз помидор`: posts with either word, those with both first, then newest.
      A word matches by its start: "арбуз" also finds "арбузы", "#арбузный"; '#' is optional.
    - `-огурец` in `q`: without posts that have this word.
    - `kind=image|video`, `mode=2k|4k`, `author=<name>` (case-insensitive): filters.
    """
    page = service.search(
        user.id, text=q, kind=kind, mode=mode, author=author, limit=limit, cursor=cursor
    )
    return SearchPageResponse.from_page(page, user.id)


@router.get("/tags", response_model=list[TagResponse])
def get_tags(
    _: CurrentUser,
    service: Service,
    prefix: Annotated[str, Query(max_length=51)] = "",
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> list[TagResponse]:
    """Most used tags (for search suggestions); `prefix=ани` filters by the beginning."""
    return [TagResponse.from_count(t) for t in service.popular_tags(prefix=prefix, limit=limit)]


@router.get("/feed/{post_id}", response_model=FeedItemResponse)
def get_post(post_id: UUID, user: CurrentUser, service: Service) -> FeedItemResponse:
    return FeedItemResponse.from_item(service.get_item(post_id, user.id), user.id)


@router.patch("/feed/{post_id}", response_model=FeedItemResponse)
def edit_post(
    post_id: UUID, body: DescriptionRequest, user: CurrentUser, service: Service
) -> FeedItemResponse:
    """Change the description (and so the tags) of my post; 403 for someone else's."""
    item = service.edit_description(post_id, user.id, body.description)
    return FeedItemResponse.from_item(item, user.id)


# Shown inline (no Content-Disposition: attachment): downloading from the feed comes later.
@router.get("/feed/{post_id}/media", response_class=FileResponse)
def get_post_media(post_id: UUID, user: CurrentUser, service: Service) -> FileResponse:
    """The upscaled image (PNG) or video (MP4) of the post."""
    return FileResponse(service.media_path(post_id, user.id, FileRole.OUTPUT))


@router.get("/feed/{post_id}/original", response_class=FileResponse)
def get_post_original(post_id: UUID, user: CurrentUser, service: Service) -> FileResponse:
    return FileResponse(service.media_path(post_id, user.id, FileRole.INPUT))


@router.put("/feed/{post_id}/like", response_model=FeedItemResponse)
def like_post(post_id: UUID, user: CurrentUser, service: Service) -> FeedItemResponse:
    """Like the post; liking it again changes nothing. Returns the post with new counts."""
    return FeedItemResponse.from_item(service.like(post_id, user.id), user.id)


@router.delete("/feed/{post_id}/like", response_model=FeedItemResponse)
def unlike_post(post_id: UUID, user: CurrentUser, service: Service) -> FeedItemResponse:
    return FeedItemResponse.from_item(service.unlike(post_id, user.id), user.id)


@router.get("/feed/{post_id}/comments", response_model=CommentPageResponse)
def list_comments(
    post_id: UUID,
    user: CurrentUser,
    service: Service,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> CommentPageResponse:
    """Comments of the post, oldest first."""
    page = service.comments(post_id, user.id, limit=limit, cursor=cursor)
    return CommentPageResponse.from_page(page, user.id)


@router.post(
    "/feed/{post_id}/comments",
    response_model=CommentResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_comment(
    post_id: UUID, body: CommentRequest, user: CurrentUser, service: Service
) -> CommentResponse:
    """Any logged-in user can comment on any post, their own included."""
    return CommentResponse.from_view(service.add_comment(post_id, user.id, body.text), user.id)


@router.delete("/feed/{post_id}/comments/{comment_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_comment(
    post_id: UUID, comment_id: UUID, user: CurrentUser, service: Service
) -> Response:
    """Delete a comment: allowed for its author and for the post's owner (403 otherwise)."""
    service.delete_comment(post_id, comment_id, user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
