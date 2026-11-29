import os

from fastapi import APIRouter, Depends, HTTPException, Request
from google.auth.transport import requests as g_requests
from google.oauth2 import id_token
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import Review, User, get_db, now

from app.build import BUILD

router = APIRouter()


def google_client_id() -> str:
    return os.getenv("GOOGLE_CLIENT_ID", "")


def verify_google_token(token: str) -> dict:
    """Verify a Google ID token (signature, expiry, issuer, and that it was issued
    for OUR client id). Kept separate so tests can replace it."""
    return id_token.verify_oauth2_token(token, g_requests.Request(), google_client_id())


def admin_email() -> str:
    return os.getenv("ADMIN_EMAIL", "neomvubu1@gmail.com").strip().lower()


def is_admin_claims(claims: dict) -> bool:
    """True only for the owner's Google account (verified email). The email is compared, never stored."""
    email = (claims.get("email") or "").strip().lower()
    return bool(email) and claims.get("email_verified") is True and email == admin_email()


def public_name(claims: dict) -> str:
    """'Given F.' (first name + last initial): enough to read as a person, not a full name."""
    given = (claims.get("given_name") or "").strip()
    family = (claims.get("family_name") or "").strip()
    if given:
        return f"{given} {family[0]}." if family else given
    name = (claims.get("name") or "").strip()
    return name.split()[0] if name else "Anonymous"


def user_json(user: User) -> dict:
    return {"id": user.id, "name": user.display_name, "picture": user.picture}


def current_user(request: Request, db: Session = Depends(get_db)) -> User | None:
    uid = request.session.get("uid")
    return db.get(User, uid) if uid else None


def require_user(user: User | None = Depends(current_user)) -> User:
    if user is None:
        raise HTTPException(401, detail="Please sign in first")
    return user


# ---- Auth ---------------------------------------------------------------

@router.get("/config")
def config():
    return {"google_client_id": google_client_id() or None, "build": BUILD}


class GoogleLogin(BaseModel):
    credential: str = Field(min_length=10, max_length=4096)


@router.post("/auth/google")
def google_login(body: GoogleLogin, request: Request, db: Session = Depends(get_db)):
    if not google_client_id():
        raise HTTPException(503, detail="Google sign-in isn't set up on this server")
    if body.credential.count(".") != 2:  # not even JWT-shaped: reject without calling Google
        raise HTTPException(401, detail="Google sign-in could not be verified")
    try:
        claims = verify_google_token(body.credential)
    except ValueError:
        raise HTTPException(401, detail="Google sign-in could not be verified")
    except Exception as e:  # e.g. couldn't download Google's signing keys
        raise HTTPException(502, detail=f"Couldn't reach Google to verify sign-in: {e}")

    sub = claims["sub"]
    user = db.scalar(select(User).where(User.google_sub == sub))
    if user is None:
        user = User(google_sub=sub, display_name=public_name(claims), picture=claims.get("picture"))
        db.add(user)
    else:
        user.display_name = public_name(claims)
        user.picture = claims.get("picture")
    user.is_admin = is_admin_claims(claims)
    db.commit()

    request.session.clear()
    request.session["uid"] = user.id
    return {"user": user_json(user)}


@router.post("/auth/logout")
def logout(request: Request):
    request.session.clear()
    return {"ok": True}


@router.get("/me")
def me(user: User | None = Depends(current_user)):
    return {"user": user_json(user) if user else None}


# ---- Reviews of InVerse ------------------------------------------------------

class ReviewIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str = Field("", max_length=1000)


def review_json(r: Review, viewer: User | None) -> dict:
    return {
        "id": r.id,
        "rating": r.rating,
        "comment": r.comment,
        "name": r.user.display_name,
        "picture": r.user.picture,
        "date": r.updated_at.date().isoformat(),
        "mine": bool(viewer and viewer.id == r.user_id),
        "pinned": bool(r.user.is_admin),
    }


@router.get("/reviews")
def list_reviews(db: Session = Depends(get_db), viewer: User | None = Depends(current_user)):
    rows = db.scalars(select(Review).join(User, Review.user_id == User.id).order_by(User.is_admin.desc(), Review.updated_at.desc()).limit(50)).unique().all()
    count, avg = db.execute(select(func.count(Review.id), func.avg(Review.rating))).one()
    mine = db.scalar(select(Review).where(Review.user_id == viewer.id)) if viewer else None
    return {
        "count": count,
        "average": round(float(avg), 2) if avg is not None else None,
        "reviews": [review_json(r, viewer) for r in rows],
        "mine": review_json(mine, viewer) if mine else None,
    }


@router.post("/reviews")
def post_review(body: ReviewIn, db: Session = Depends(get_db), user: User = Depends(require_user)):
    review = db.scalar(select(Review).where(Review.user_id == user.id))
    comment = body.comment.strip()
    if review is None:
        review = Review(user_id=user.id, rating=body.rating, comment=comment)
        db.add(review)
    else:
        review.rating, review.comment, review.updated_at = body.rating, comment, now()
    db.commit()
    db.refresh(review)
    return review_json(review, user)


@router.delete("/reviews/mine")
def delete_my_review(db: Session = Depends(get_db), user: User = Depends(require_user)):
    review = db.scalar(select(Review).where(Review.user_id == user.id))
    if review is not None:
        db.delete(review)
        db.commit()
    return {"ok": True}
