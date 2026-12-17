import unittest

from backend_fastapi.rag import (
    chunk_file,
    cosine_sim,
    detect_language,
    should_include_path,
)


class TestRagHelpers(unittest.TestCase):
    def test_should_include_path(self) -> None:
        self.assertTrue(should_include_path("app/main.py", 420))
        self.assertFalse(should_include_path("node_modules/pkg/index.js", 420))
        self.assertFalse(should_include_path("package-lock.json", 420))
        self.assertFalse(should_include_path("empty.py", 0))

    def test_detect_language(self) -> None:
        self.assertEqual(detect_language("app/routes.py"), "Python")
        self.assertEqual(detect_language("src/App.tsx"), "TSX")

    def test_chunk_file_preserves_lines_and_symbol(self) -> None:
        lines = [f"x_{i} = {i}" for i in range(25)]
        lines.extend([
            "def handle_checkout():",
            "    return True",
        ])
        chunks = chunk_file("r1", "f1", "app/routes.py", "Python", "\n".join(lines))
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[1]["symbol_name"], "handle_checkout")
        self.assertEqual(chunks[1]["end_line"], len(lines))

    def test_cosine_similarity(self) -> None:
        self.assertAlmostEqual(cosine_sim([1.0, 0.0], [1.0, 0.0]), 1.0)
        self.assertAlmostEqual(cosine_sim([1.0, 0.0], [0.0, 1.0]), 0.0)


if __name__ == "__main__":
    unittest.main()
