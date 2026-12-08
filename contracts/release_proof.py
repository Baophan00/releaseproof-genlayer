# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
"""ReleaseProof — a public ledger that checks software release claims at the source.

A maintainer registers a GitHub repository and a tag. Anyone may then ask the
contract to verify that claim. One consensus round makes every validator fetch
the public GitHub release API itself, parse the JSON, require the returned tag
to equal the claimed tag, and agree on the canonical release facts. There is no
model call: exact JSON fields are compared, so a release is verified by GitHub's
answer, not by the submitter's word.

    register        a repository and tag become a pending claim
    verify          every validator reads the GitHub API and must agree on the
                    tag, title, publication date, asset count, target commitish
                    and release URL; the record becomes verified only on a match
    get_release     the stored record
    list_releases   the public ledger, newest first
    releases_of     the ledger filtered by repository owner
    stats           counts for the console
    is_verified     a small view for callers

A failed read changes nothing. A draft release, a missing field, a non-JSON
answer, a network failure or a tag mismatch raises and leaves the stored
record exactly as it was: a pending claim stays pending, and a verified
record keeps its historical attestation unchanged. That preserved attestation
is evidence of the last successful check only; it does not establish that the
release still exists on GitHub. Only exact JSON from GitHub can create or
refresh a verified record, so a broken fetch can never turn into one.
"""

import json
from dataclasses import dataclass
from datetime import datetime, timezone

from genlayer import *

PENDING = "pending"
VERIFIED = "verified"

MAX_REPO = 140
MAX_OWNER = 39
MAX_NAME = 100
MAX_TAG = 100
MAX_BODY = 200_000
MAX_URL = 400
MAX_TITLE = 300
MAX_COMMIT = 120
MAX_ASSETS = 500
ASSET_NAMES_KEPT = 5

ALLOWED_ERRORS = (
    "unreachable",
    "too_large",
    "not_json",
    "not_found",
    "missing_fields",
    "draft",
    "tag_mismatch",
    "url_insecure",
)

ERROR_TEXT = {
    "unreachable": "the GitHub release API could not be reached; no state was changed",
    "too_large": "the GitHub release response was too large to trust",
    "not_json": "the GitHub release API did not return a JSON object",
    "not_found": "no published GitHub release exists for this repository and tag",
    "missing_fields": "the GitHub release response is missing required fields",
    "draft": "this GitHub release is a draft; a draft is not a published claim",
    "tag_mismatch": "the GitHub release returned a different tag than the one registered",
    "url_insecure": "the GitHub release URL is not an https URL",
}


def _ascii_alnum(ch: str) -> bool:
    return ("a" <= ch <= "z") or ("A" <= ch <= "Z") or ("0" <= ch <= "9")


def _safe_repo_name_char(ch: str) -> bool:
    return _ascii_alnum(ch) or ch == "-" or ch == "_" or ch == "."


def _safe_tag_char(ch: str) -> bool:
    return _ascii_alnum(ch) or ch == "-" or ch == "_" or ch == "."


@allow_storage
@dataclass
class Release:
    id: u256
    submitter: str
    repo: str
    tag: str
    title: str
    published_at: str
    assets_count: u256
    release_url: str
    target_commitish: str
    status: str
    verified_at: u256
    last_error: str


class ReleaseProof(gl.Contract):
    releases: TreeMap[str, Release]
    release_ids: DynArray[str]
    keys: TreeMap[str, str]
    next_id: u256

    def __init__(self) -> None:
        pass

    # ---------------------------------------------------------------- helpers

    def _sender(self) -> str:
        return str(gl.message.sender_address).lower()

    def _now(self) -> u256:
        return u256(int(datetime.now(timezone.utc).timestamp()))

    def _validate_repo(self, repo: str) -> str:
        if not isinstance(repo, str):
            raise gl.vm.UserError("the repository must be text in owner/name form")
        text = repo.strip()
        if len(text) == 0 or len(text) > MAX_REPO:
            raise gl.vm.UserError(
                f"the repository must be 1-{MAX_REPO} characters in owner/name form")
        if text.count("/") != 1:
            raise gl.vm.UserError(
                f"the repository {text!r} must be exactly owner/name")
        owner, name = text.split("/")
        if len(owner) == 0 or len(owner) > MAX_OWNER:
            raise gl.vm.UserError(
                f"the repository owner must be 1-{MAX_OWNER} characters")
        if owner[0] == "-" or owner[-1] == "-":
            raise gl.vm.UserError("the repository owner cannot start or end with a hyphen")
        for ch in owner:
            if not (_ascii_alnum(ch) or ch == "-"):
                raise gl.vm.UserError(
                    "the repository owner may contain only letters, digits and hyphens")
        if len(name) == 0 or len(name) > MAX_NAME:
            raise gl.vm.UserError(
                f"the repository name must be 1-{MAX_NAME} characters")
        if name in (".", "..") or ".." in name:
            raise gl.vm.UserError("the repository name is not a safe GitHub name")
        if name[0] == "-":
            raise gl.vm.UserError("the repository name cannot start with a hyphen")
        for ch in name:
            if not _safe_repo_name_char(ch):
                raise gl.vm.UserError(
                    "the repository name may contain only letters, digits, dot, "
                    "hyphen and underscore")
        return text

    def _validate_tag(self, tag: str) -> str:
        if not isinstance(tag, str):
            raise gl.vm.UserError("the tag must be text")
        text = tag.strip()
        if len(text) == 0 or len(text) > MAX_TAG:
            raise gl.vm.UserError(f"the tag must be 1-{MAX_TAG} characters")
        if text in (".", "..") or ".." in text:
            raise gl.vm.UserError("the tag is not a safe Git tag")
        if not _ascii_alnum(text[0]):
            raise gl.vm.UserError("the tag must start with a letter or a digit")
        for ch in text:
            if not _safe_tag_char(ch):
                raise gl.vm.UserError(
                    "the tag may contain only letters, digits, dot, hyphen and underscore")
        return text

    def _key(self, repo: str, tag: str) -> str:
        # Repository names on GitHub are case-insensitive, so the owner/name
        # part is lowercased. Tags are case-sensitive, and GitHub supports
        # tags that differ only by case, so the tag part keeps its exact case:
        # registering a wrong-case tag can never block the correct tag, and
        # case-distinct tags coexist as separate claims.
        return repo.lower() + "@" + tag

    def _load(self, release_id: str) -> Release:
        text = str(release_id).strip()
        found = self.releases.get(text)
        if found is None:
            raise gl.vm.UserError(f"no such release: {release_id!r}")
        return found

    def _dict(self, release: Release) -> dict:
        return {
            "id": int(release.id),
            "submitter": release.submitter,
            "repo": release.repo,
            "tag": release.tag,
            "title": release.title,
            "published_at": release.published_at,
            "assets_count": int(release.assets_count),
            "release_url": release.release_url,
            "target_commitish": release.target_commitish,
            "status": release.status,
            "verified_at": int(release.verified_at),
            "last_error": release.last_error,
        }

    def _api_url(self, repo: str, tag: str) -> str:
        return "https://api.github.com/repos/" + repo + "/releases/tags/" + tag

    # ------------------------------------------------------------------ write

    @gl.public.write
    def register(self, repo: str, tag: str) -> dict:
        clean_repo = self._validate_repo(repo)
        clean_tag = self._validate_tag(tag)
        key = self._key(clean_repo, clean_tag)
        existing = self.keys.get(key)
        if existing is not None and existing != "":
            raise gl.vm.UserError(
                f"{clean_repo}@{clean_tag} is already registered as release {existing}")
        number = int(self.next_id) + 1
        release_id = str(number)
        release = Release(
            id=u256(number),
            submitter=self._sender(),
            repo=clean_repo,
            tag=clean_tag,
            title="",
            published_at="",
            assets_count=u256(0),
            release_url="",
            target_commitish="",
            status=PENDING,
            verified_at=u256(0),
            last_error="",
        )
        self.releases[release_id] = release
        self.release_ids.append(release_id)
        self.keys[key] = release_id
        self.next_id = u256(number)
        return self._dict(release)

    @gl.public.write
    def verify(self, release_id: str) -> dict:
        release = self._load(release_id)
        url = self._api_url(release.repo, release.tag)
        claimed_tag = release.tag

        def read() -> str:
            # Every validator runs this callback itself. It returns one
            # canonical string; strict_eq compares those strings exactly, so all
            # validators must have read the same release facts from GitHub.
            try:
                body = gl.nondet.web.render(url, mode="text")
            except Exception:
                return "ERR unreachable"
            if body is None:
                return "ERR unreachable"
            if isinstance(body, bytes):
                try:
                    body = body.decode("utf-8", errors="replace")
                except Exception:
                    return "ERR unreachable"
            if not isinstance(body, str):
                return "ERR unreachable"
            if len(body) > MAX_BODY:
                return "ERR too_large"
            text = body.strip()
            if len(text) == 0:
                return "ERR unreachable"
            if text[0] != "{":
                return "ERR not_json"
            try:
                data = json.loads(text)
            except Exception:
                return "ERR not_json"
            if not isinstance(data, dict):
                return "ERR not_json"
            if "tag_name" not in data:
                message = data.get("message")
                if isinstance(message, str) and len(message) > 0:
                    return "ERR not_found"
                return "ERR missing_fields"
            tag_name = data.get("tag_name")
            if not isinstance(tag_name, str):
                return "ERR missing_fields"
            if tag_name != claimed_tag:
                return "ERR tag_mismatch"
            if data.get("draft") is True:
                return "ERR draft"
            name = data.get("name")
            if name is None:
                name = tag_name
            if not isinstance(name, str):
                return "ERR missing_fields"
            published_at = data.get("published_at")
            if not isinstance(published_at, str) or len(published_at) == 0:
                return "ERR missing_fields"
            if len(published_at) > 40:
                return "ERR missing_fields"
            html_url = data.get("html_url")
            if not isinstance(html_url, str) or len(html_url) == 0:
                return "ERR missing_fields"
            if len(html_url) > MAX_URL:
                return "ERR missing_fields"
            if not html_url.startswith("https://"):
                return "ERR url_insecure"
            target_commitish = data.get("target_commitish")
            if not isinstance(target_commitish, str):
                return "ERR missing_fields"
            if len(target_commitish) > MAX_COMMIT:
                return "ERR missing_fields"
            assets = data.get("assets")
            if not isinstance(assets, list):
                return "ERR missing_fields"
            if len(assets) > MAX_ASSETS:
                return "ERR too_large"
            names = []
            for asset in assets:
                if isinstance(asset, dict):
                    asset_name = asset.get("name")
                    if not isinstance(asset_name, str):
                        asset_name = ""
                else:
                    asset_name = ""
                if len(asset_name) > 200:
                    asset_name = asset_name[:200]
                names.append(asset_name)
            payload = {
                "tag_name": tag_name,
                "name": name[:MAX_TITLE],
                "published_at": published_at,
                "html_url": html_url,
                "target_commitish": target_commitish,
                "assets_count": len(assets),
                "assets": names[:ASSET_NAMES_KEPT],
            }
            return "OK " + json.dumps(payload, sort_keys=True, separators=(",", ":"))

        canonical = gl.eq_principle.strict_eq(read)

        if not isinstance(canonical, str):
            raise gl.vm.UserError("the validators did not return a release reading")
        if canonical.startswith("ERR "):
            code = canonical[4:].strip()
            if code not in ALLOWED_ERRORS:
                code = "unreachable"
            raise gl.vm.UserError(ERROR_TEXT[code])
        if not canonical.startswith("OK "):
            raise gl.vm.UserError("the validators did not return a release reading")
        try:
            data = json.loads(canonical[3:])
        except Exception:
            raise gl.vm.UserError("the validators returned an unreadable release reading")
        if not isinstance(data, dict):
            raise gl.vm.UserError("the validators returned an unreadable release reading")

        # Defence in depth: the canonical string came from consensus, but the
        # record may only be written if it still satisfies the same rules.
        if data.get("tag_name") != claimed_tag:
            raise gl.vm.UserError(ERROR_TEXT["tag_mismatch"])
        html_url = data.get("html_url")
        if not isinstance(html_url, str) or not html_url.startswith("https://"):
            raise gl.vm.UserError(ERROR_TEXT["url_insecure"])
        if len(html_url) > MAX_URL:
            raise gl.vm.UserError(ERROR_TEXT["missing_fields"])
        title = data.get("name")
        published_at = data.get("published_at")
        target_commitish = data.get("target_commitish")
        assets_count = data.get("assets_count")
        if not isinstance(title, str) or not isinstance(published_at, str):
            raise gl.vm.UserError(ERROR_TEXT["missing_fields"])
        if not isinstance(target_commitish, str) or not isinstance(assets_count, int):
            raise gl.vm.UserError(ERROR_TEXT["missing_fields"])

        release.title = title[:MAX_TITLE]
        release.published_at = published_at
        release.assets_count = u256(assets_count)
        release.release_url = html_url
        release.target_commitish = target_commitish
        release.status = VERIFIED
        release.verified_at = self._now()
        release.last_error = ""
        self.releases[str(release_id).strip()] = release
        return self._dict(release)

    # ------------------------------------------------------------------- read

    @gl.public.view
    def get_release(self, release_id: str) -> dict:
        return self._dict(self._load(release_id))

    @gl.public.view
    def list_releases(self, offset: int, limit: int) -> list:
        start = int(offset)
        if start < 0:
            start = 0
        cap = int(limit)
        if cap <= 0:
            return []
        if cap > 100:
            cap = 100
        out = []
        total = len(self.release_ids)
        index = total - 1 - start
        while index >= 0 and len(out) < cap:
            release_id = self.release_ids[index]
            release = self.releases.get(release_id)
            if release is not None:
                out.append(self._dict(release))
            index -= 1
        return out

    @gl.public.view
    def releases_of(self, owner: str) -> list:
        wanted = str(owner).strip().lower()
        if len(wanted) == 0:
            return []
        out = []
        index = len(self.release_ids) - 1
        while index >= 0:
            release = self.releases.get(self.release_ids[index])
            if release is not None:
                repo_owner = release.repo.split("/")[0].lower()
                if repo_owner == wanted:
                    out.append(self._dict(release))
            index -= 1
        return out

    @gl.public.view
    def stats(self) -> dict:
        pending = 0
        verified = 0
        repos = {}
        for release_id in self.release_ids:
            release = self.releases.get(release_id)
            if release is None:
                continue
            if release.status == VERIFIED:
                verified += 1
            else:
                pending += 1
            repos[release.repo.lower()] = 1
        return {
            "releases": len(self.release_ids),
            "pending": pending,
            "verified": verified,
            "repositories": len(repos),
        }

    @gl.public.view
    def is_verified(self, release_id: str) -> bool:
        return self._load(release_id).status == VERIFIED
