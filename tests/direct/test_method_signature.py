"""AST regressions for the ReleaseProof contract shape.

These are cheap structural checks that catch the mistakes direct execution
cannot see: a helper that forgot ``self``, a method without a return annotation,
or a storage field that drifted to a plain ``int``.
"""

import ast
from pathlib import Path

CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "release_proof.py"
HEADER = '# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }'


def tree():
    return ast.parse(CONTRACT.read_text(encoding="utf-8"))


def contract_class():
    for node in tree().body:
        if isinstance(node, ast.ClassDef) and node.name == "ReleaseProof":
            return node
    raise AssertionError("ReleaseProof class is missing")


def release_class():
    for node in tree().body:
        if isinstance(node, ast.ClassDef) and node.name == "Release":
            return node
    raise AssertionError("Release dataclass is missing")


def test_header_is_exact():
    assert CONTRACT.read_text(encoding="utf-8").splitlines()[0] == HEADER


def test_release_dataclass_fields_are_exact():
    node = release_class()
    fields = []
    for item in node.body:
        if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name):
            fields.append(item.target.id)
    assert fields == [
        "id",
        "submitter",
        "repo",
        "tag",
        "title",
        "published_at",
        "assets_count",
        "release_url",
        "target_commitish",
        "status",
        "verified_at",
        "last_error",
    ]
    decorators = []
    for dec in node.decorator_list:
        if isinstance(dec, ast.Name):
            decorators.append(dec.id)
        elif isinstance(dec, ast.Attribute):
            decorators.append(dec.attr)
    assert "allow_storage" in decorators
    assert "dataclass" in decorators


def test_every_method_takes_self_first_and_returns_an_annotation():
    problems = []
    for item in contract_class().body:
        if not isinstance(item, ast.FunctionDef):
            continue
        args = [arg.arg for arg in item.args.args]
        if not args or args[0] != "self":
            problems.append(f"{item.name}: self is not the first argument ({args})")
        if item.returns is None:
            problems.append(f"{item.name}: no return annotation")
        if item.name == "__init__":
            assert item.returns is not None, "__init__ has no return annotation"
    assert problems == []


def test_no_static_methods():
    names = []
    for item in contract_class().body:
        if isinstance(item, ast.FunctionDef):
            for dec in item.decorator_list:
                if isinstance(dec, ast.Name) and dec.id == "staticmethod":
                    names.append(item.name)
    assert names == []


def test_public_write_surface_has_no_status_parameter():
    for item in contract_class().body:
        if not isinstance(item, ast.FunctionDef) or item.name != "register":
            continue
        args = [a.arg for a in item.args.args]
        assert args == ["self", "repo", "tag"]
    for item in contract_class().body:
        if not isinstance(item, ast.FunctionDef) or item.name != "verify":
            continue
        args = [a.arg for a in item.args.args]
        assert args == ["self", "release_id"]


def test_storage_fields_and_types():
    fields = {}
    for item in contract_class().body:
        if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name):
            annotation = ast.unparse(item.annotation)
            fields[item.target.id] = annotation
    assert fields["releases"] == "TreeMap[str, Release]"
    assert fields["release_ids"] == "DynArray[str]"
    assert fields["keys"] == "TreeMap[str, str]"
    assert fields["next_id"] == "u256"
