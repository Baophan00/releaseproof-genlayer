"""Direct-mode tests for ReleaseProof.

    /Users/baophan/agent-escrow-genlayer/.venv/bin/python -m pytest tests/direct -q

Every validator reads the same public GitHub release API. Web calls are mocked
through the SDK's own nondeterministic harness; the contract itself is not
mocked, so validation, JSON parsing and the stored record are all exercised.
"""

import json
import re
import time
from datetime import datetime, timezone

import pytest

CONTRACT = "contracts/release_proof.py"

API_220 = "https://api.github.com/repos/genlayerlabs/genlayer-js/releases/tags/v2.2.0"
API_210 = "https://api.github.com/repos/genlayerlabs/genlayer-js/releases/tags/v2.1.0"


def who(addr):
    from genlayer import Address

    return str(Address(bytes(addr))).lower()


def deploy(direct_deploy):
    return direct_deploy(CONTRACT)


def payload(
    tag="v2.2.0",
    name="v2.2.0",
    published_at="2026-11-26T13:38:29Z",
    html_url=None,
    target_commitish="main",
    assets=None,
    draft=False,
):
    if html_url is None:
        html_url = f"https://github.com/genlayerlabs/genlayer-js/releases/tag/{tag}"
    return {
        "tag_name": tag,
        "name": name,
        "published_at": published_at,
        "html_url": html_url,
        "target_commitish": target_commitish,
        "draft": draft,
        "assets": [] if assets is None else assets,
    }


def mock_release(direct_vm, repo, tag, body, status=200):
    direct_vm.mock_web(
        re.escape(f"https://api.github.com/repos/{repo}/releases/tags/{tag}"),
        {"status": status, "body": body if isinstance(body, str) else json.dumps(body)},
    )


def registered(contract, direct_vm, sender, repo="genlayerlabs/genlayer-js", tag="v2.2.0"):
    direct_vm.sender = sender
    return contract.register(repo, tag)


class TestRegister:
    def test_register_records_a_pending_claim(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        out = registered(contract, direct_vm, direct_alice)

        assert out["id"] == 1
        assert out["submitter"] == who(direct_alice)
        assert out["repo"] == "genlayerlabs/genlayer-js"
        assert out["tag"] == "v2.2.0"
        assert out["status"] == "pending"
        assert out["verified_at"] == 0
        assert out["title"] == ""
        assert out["assets_count"] == 0
        assert contract.get_release("1")["status"] == "pending"

    def test_register_refuses_bad_repository_shapes(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        direct_vm.sender = direct_alice

        with direct_vm.expect_revert("owner/name"):
            contract.register("noslash", "v1")
        with direct_vm.expect_revert("exactly owner/name"):
            contract.register("a/b/c", "v1")
        with direct_vm.expect_revert("owner cannot start"):
            contract.register("-bad/repo", "v1")
        with direct_vm.expect_revert("owner may contain"):
            contract.register("own er/repo", "v1")
        with direct_vm.expect_revert("safe GitHub name"):
            contract.register("owner/..", "v1")
        with direct_vm.expect_revert("name must be 1"):
            contract.register("owner/", "v1")
        with direct_vm.expect_revert("name must be 1"):
            contract.register("owner/" + "a" * 101, "v1")

    def test_register_refuses_unsafe_tags(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        direct_vm.sender = direct_alice

        with direct_vm.expect_revert("tag must be 1"):
            contract.register("a/repo", "")
        with direct_vm.expect_revert("tag may contain only"):
            contract.register("a/repo", "v1/rc")
        with direct_vm.expect_revert("tag must start"):
            contract.register("a/repo", "-v1")
        with direct_vm.expect_revert("safe Git tag"):
            contract.register("a/repo", "..")
        with direct_vm.expect_revert("safe Git tag"):
            contract.register("a/repo", "v1..2")
        with direct_vm.expect_revert("tag may contain only"):
            contract.register("a/repo", "v1 beta")
        with direct_vm.expect_revert("tag must be 1"):
            contract.register("a/repo", "v" * 101)

    def test_duplicate_repo_with_same_tag_case_is_refused_regardless_of_repo_case(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.2.0")

        # Repository names are case-insensitive on GitHub, so the same exact
        # tag under a differently-cased repository is still the same claim.
        with direct_vm.expect_revert("already registered as release 1"):
            registered(contract, direct_vm, direct_alice, "GenLayerLabs/GenLayer-JS", "v2.2.0")

        assert contract.stats()["releases"] == 1

    def test_wrong_case_tag_does_not_block_correct_tag_and_case_distinct_tags_coexist(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        # Register the wrong-case tag first. Under the old lowercased key this
        # permanently blocked the correct tag below.
        wrong = registered(
            contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "V2.2.0"
        )
        correct = registered(
            contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.2.0"
        )

        assert wrong["id"] == 1
        assert wrong["tag"] == "V2.2.0"
        assert correct["id"] == 2
        assert correct["tag"] == "v2.2.0"
        assert contract.stats() == {
            "releases": 2,
            "pending": 2,
            "verified": 0,
            "repositories": 1,
        }

        # The exact duplicate of the correct-case tag is still refused.
        with direct_vm.expect_revert("already registered as release 2"):
            registered(
                contract, direct_vm, direct_alice, "GenLayerLabs/GenLayer-JS", "v2.2.0"
            )

        # The correct-case claim verifies against GitHub's exact answer...
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", payload(tag="v2.2.0"))
        out = contract.verify("2")
        assert out["status"] == "verified"
        assert out["tag"] == "v2.2.0"

        # ...while the wrong-case claim can never verify against that answer
        # and stays pending as its own separate claim.
        direct_vm.clear_mocks()
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "V2.2.0", payload(tag="v2.2.0"))
        with direct_vm.expect_revert("different tag"):
            contract.verify("1")
        assert contract.get_release("1")["status"] == "pending"
        assert contract.get_release("1")["tag"] == "V2.2.0"
        assert contract.get_release("2")["status"] == "verified"

    def test_repo_and_tag_keep_their_case_in_the_record(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        out = registered(contract, direct_vm, direct_alice, "GenLayerLabs/GenLayer-JS", "V2.2.0")

        assert out["repo"] == "GenLayerLabs/GenLayer-JS"
        assert out["tag"] == "V2.2.0"
        assert contract.get_release("1")["repo"] == "GenLayerLabs/GenLayer-JS"

    def test_a_second_repository_gets_the_next_id(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        first = registered(contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.2.0")
        second = registered(contract, direct_vm, direct_alice, "nousresearch/hermes-agent", "v0.9.0")

        assert first["id"] == 1
        assert second["id"] == 2
        assert contract.stats() == {
            "releases": 2,
            "pending": 2,
            "verified": 0,
            "repositories": 2,
        }


class TestVerify:
    def test_verify_stores_the_exact_release_fields(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        direct_vm.warp("2026-12-04T10:00:00+00:00")
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            payload(assets=[{"name": "genlayer-js-2.2.0.tgz"}, {"name": "SHA256SUMS"}]),
        )

        out = contract.verify("1")

        assert out["status"] == "verified"
        assert out["title"] == "v2.2.0"
        assert out["published_at"] == "2026-11-26T13:38:29Z"
        assert out["assets_count"] == 2
        assert out["release_url"] == "https://github.com/genlayerlabs/genlayer-js/releases/tag/v2.2.0"
        assert out["target_commitish"] == "main"
        assert out["verified_at"] > 0
        assert out["last_error"] == ""
        assert contract.is_verified("1") is True

    def test_mock_web_matches_the_exact_release_api_url(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        direct_vm.mock_web(API_220, {"status": 200, "body": json.dumps(payload())})
        direct_vm.warp("2026-12-04T10:05:00+00:00")

        out = contract.verify("1")

        assert out["status"] == "verified"
        assert out["release_url"] == "https://github.com/genlayerlabs/genlayer-js/releases/tag/v2.2.0"

    def test_verify_calls_the_api_for_the_registered_case(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice, "GenLayerLabs/GenLayer-JS", "V2.2.0")
        mock_release(direct_vm, "GenLayerLabs/GenLayer-JS", "V2.2.0", payload(tag="V2.2.0"))

        out = contract.verify("1")

        assert out["status"] == "verified"
        assert out["repo"] == "GenLayerLabs/GenLayer-JS"

    def test_tag_mismatch_is_refused_and_state_stays_pending(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.2.0")
        other = payload(tag="v2.1.0", name="v2.1.0")
        other["html_url"] = "https://github.com/genlayerlabs/genlayer-js/releases/tag/v2.1.0"
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", other)

        with direct_vm.expect_revert("different tag"):
            contract.verify("1")

        after = contract.get_release("1")
        assert after["status"] == "pending"
        assert after["title"] == ""
        assert after["verified_at"] == 0
        assert after["last_error"] == ""

    def test_non_json_answer_is_refused(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", "{this is not json")

        with direct_vm.expect_revert("did not return a JSON object"):
            contract.verify("1")
        assert contract.get_release("1")["status"] == "pending"

    def test_github_404_is_refused(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            {"message": "Not Found", "documentation_url": "https://docs.github.com"},
            status=404,
        )

        with direct_vm.expect_revert("no published GitHub release"):
            contract.verify("1")
        assert contract.get_release("1")["status"] == "pending"

    def test_unreachable_api_is_refused(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)

        with direct_vm.expect_revert("could not be reached"):
            contract.verify("1")
        assert contract.get_release("1")["status"] == "pending"

    def test_draft_release_is_refused(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            payload(draft=True),
        )

        with direct_vm.expect_revert("draft"):
            contract.verify("1")
        assert contract.get_release("1")["status"] == "pending"

    def test_missing_required_fields_are_refused(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        broken = payload()
        del broken["html_url"]
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", broken)

        with direct_vm.expect_revert("missing required fields"):
            contract.verify("1")
        assert contract.get_release("1")["status"] == "pending"

    def test_insecure_release_url_is_refused(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            payload(html_url="http://github.com/genlayerlabs/genlayer-js/releases/tag/v2.2.0"),
        )

        with direct_vm.expect_revert("not an https URL"):
            contract.verify("1")
        assert contract.get_release("1")["status"] == "pending"

    def test_assets_are_counted_even_when_there_are_many(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        assets = [{"name": f"artifact-{i}.zip"} for i in range(23)]
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", payload(assets=assets))

        out = contract.verify("1")

        assert out["assets_count"] == 23
        assert out["status"] == "verified"

    def test_a_zero_asset_release_is_valid(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", payload(assets=[]))

        out = contract.verify("1")

        assert out["assets_count"] == 0
        assert out["status"] == "verified"

    def test_oversized_body_is_refused(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        big = json.dumps(payload()) + " " * 200_001
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", big)

        with direct_vm.expect_revert("too large"):
            contract.verify("1")
        assert contract.get_release("1")["status"] == "pending"

    def test_unknown_release_is_refused(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        direct_vm.sender = direct_alice

        with direct_vm.expect_revert("no such release"):
            contract.verify("99")
        with direct_vm.expect_revert("no such release"):
            contract.get_release("99")
        with direct_vm.expect_revert("no such release"):
            contract.is_verified("99")

    def test_a_failed_claim_can_be_verified_on_a_later_attempt(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        direct_vm.mock_web(re.escape(API_220), {"status": 200, "body": "not json"})
        with direct_vm.expect_revert("did not return a JSON object"):
            contract.verify("1")

        direct_vm.clear_mocks()
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", payload())

        out = contract.verify("1")

        assert out["status"] == "verified"
        assert contract.get_release("1")["status"] == "verified"

    def test_reverify_updates_the_verification_timestamp_and_title(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", payload(name="v2.2.0"))
        first = contract.verify("1")
        time.sleep(1.05)
        direct_vm.clear_mocks()
        direct_vm.warp(datetime.fromtimestamp(time.time() + 3600, timezone.utc).isoformat())
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            payload(name="genlayer-js v2.2.0"),
        )

        second = contract.verify("1")

        assert second["status"] == "verified"
        assert second["title"] == "genlayer-js v2.2.0"
        assert second["verified_at"] > first["verified_at"]
        assert contract.stats() == {
            "releases": 1,
            "pending": 0,
            "verified": 1,
            "repositories": 1,
        }

    def test_failed_recheck_preserves_the_historical_verified_attestation(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        direct_vm.warp(datetime.fromtimestamp(time.time() + 60, timezone.utc).isoformat())
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            payload(assets=[{"name": "genlayer-js-2.2.0.tgz"}]),
        )
        first = contract.verify("1")
        assert first["status"] == "verified"
        assert first["verified_at"] > 0

        # The release disappears from GitHub: a 404 re-check must write
        # nothing. The record below is the historical attestation of the
        # last successful check, preserved exactly; it does not establish
        # that the release still exists today.
        direct_vm.clear_mocks()
        direct_vm.warp(datetime.fromtimestamp(time.time() + 120, timezone.utc).isoformat())
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            {"message": "Not Found", "documentation_url": "https://docs.github.com"},
            status=404,
        )
        with direct_vm.expect_revert("no published GitHub release"):
            contract.verify("1")

        after_404 = contract.get_release("1")
        assert after_404 == first
        assert after_404["status"] == "verified"
        assert after_404["verified_at"] == first["verified_at"]
        assert contract.is_verified("1") is True

        # A draft answer on a later re-check preserves it just the same.
        direct_vm.clear_mocks()
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            payload(draft=True),
        )
        with direct_vm.expect_revert("draft"):
            contract.verify("1")

        assert contract.get_release("1") == first
        assert contract.stats() == {
            "releases": 1,
            "pending": 0,
            "verified": 1,
            "repositories": 1,
        }

    def test_submitter_cannot_flag_verified_without_an_api_match(
        self, direct_vm, direct_deploy, direct_alice, direct_bob
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)

        # There is no status argument to smuggle a badge in.
        direct_vm.sender = direct_alice
        with pytest.raises(TypeError):
            contract.register("genlayerlabs/genlayer-js", "v2.2.1", "verified")

        # Even the submitter's own verify call needs GitHub to agree.
        mock_release(
            direct_vm,
            "genlayerlabs/genlayer-js",
            "v2.2.0",
            payload(tag="v2.2.1", name="v2.2.1"),
        )
        direct_vm.sender = direct_bob
        with direct_vm.expect_revert("different tag"):
            contract.verify("1")

        assert contract.get_release("1")["status"] == "pending"
        assert contract.is_verified("1") is False


class TestViews:
    def test_list_releases_is_newest_first_and_paginates(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.2.0")
        registered(contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.1.0")
        registered(contract, direct_vm, direct_alice, "nousresearch/hermes-agent", "v0.9.0")

        first = contract.list_releases(0, 2)
        second = contract.list_releases(2, 2)
        empty = contract.list_releases(9, 2)
        none = contract.list_releases(0, 0)

        assert [item["id"] for item in first] == [3, 2]
        assert [item["id"] for item in second] == [1]
        assert empty == []
        assert none == []

    def test_releases_of_filters_by_owner_case_insensitively(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.2.0")
        registered(contract, direct_vm, direct_alice, "nousresearch/hermes-agent", "v0.9.0")
        registered(contract, direct_vm, direct_alice, "GenLayerLabs/awesome-list", "v1.0.0")

        rows = contract.releases_of("GENLAYERLABS")

        assert [row["repo"] for row in rows] == [
            "GenLayerLabs/awesome-list",
            "genlayerlabs/genlayer-js",
        ]
        assert contract.releases_of("nobody") == []
        assert contract.releases_of("") == []

    def test_stats_counts_pending_and_verified(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.2.0")
        registered(contract, direct_vm, direct_alice, "genlayerlabs/genlayer-js", "v2.1.0")
        registered(contract, direct_vm, direct_alice, "nousresearch/hermes-agent", "v0.9.0")
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", payload())
        contract.verify("1")

        assert contract.stats() == {
            "releases": 3,
            "pending": 2,
            "verified": 1,
            "repositories": 2,
        }

    def test_is_verified_mirrors_the_stored_status(self, direct_vm, direct_deploy, direct_alice):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        assert contract.is_verified("1") is False

        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", payload())
        contract.verify("1")

        assert contract.is_verified("1") is True
        assert contract.get_release("1")["status"] == "verified"

    def test_the_real_genlayer_js_release_shape_is_accepted(
        self, direct_vm, direct_deploy, direct_alice
    ):
        contract = deploy(direct_deploy)
        registered(contract, direct_vm, direct_alice)
        real_shape = {
            "tag_name": "v2.2.0",
            "name": "v2.2.0",
            "draft": False,
            "prerelease": False,
            "created_at": "2026-11-26T13:38:29Z",
            "published_at": "2026-11-26T13:38:29Z",
            "html_url": "https://github.com/genlayerlabs/genlayer-js/releases/tag/v2.2.0",
            "target_commitish": "main",
            "assets": [],
            "body": "release notes that must not be trusted into the record",
        }
        mock_release(direct_vm, "genlayerlabs/genlayer-js", "v2.2.0", real_shape)

        out = contract.verify("1")

        assert out["release_url"].startswith("https://github.com/")
        assert out["title"] == "v2.2.0"
        assert out["assets_count"] == 0
        assert "body" not in out
        assert contract.stats()["verified"] == 1
