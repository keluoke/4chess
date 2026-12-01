"""Exercise precompute scheduling without starting engines or making network requests."""

from contextlib import redirect_stdout
from io import StringIO
from itertools import count
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import live_precompute as runner


class SchedulingTest(unittest.IsolatedAsyncioTestCase):
    async def test_active_priority_and_history_rotation_across_refreshes(self):
        live = ("wcc2026", "Live0001", None)
        boards = [("finals", "Round001", f"board{i}") for i in range(20)]
        held_board = boards[1]
        claimed = []
        attempted = []
        published = []
        active_job_done = False

        def request_job(origin, token, board, op, data=None):
            nonlocal active_job_done
            if op == "publish":
                published.append(board)
                return {}
            attempted.append(board)
            if board == held_board or (board == live and active_job_done):
                return {"status": "idle"}
            if board == live:
                active_job_done = True
            claimed.append(board)
            return {"status": "claimed", "round": board[1], "gameId": board[2],
                    "lease": str(len(claimed)), "ply": 1}

        async def analyze(job):
            return {}

        engine = lambda **kwargs: object()
        modules = {"maia_runner": SimpleNamespace(MaiaRunner=engine),
                   "sf_pool": SimpleNamespace(StockfishProcessPool=engine)}
        args = SimpleNamespace(stockfish=None, checkpoint=None, threads=1, depth=24, budget=1000,
                               fixture=None, event=None, game=None, round=None, origin="fixture", jobs=22)
        clock = count(step=31)
        with (redirect_stdout(StringIO()),
              patch.dict("sys.modules", modules),
              patch.object(runner, "time", SimpleNamespace(monotonic=lambda: next(clock))),
              patch.object(runner, "request_boards", return_value=([live], [live, *boards])) as schedule,
              patch.object(runner, "request_job", side_effect=request_job),
              patch.object(runner, "Precompute", return_value=SimpleNamespace(analyze=analyze))):
            await runner.run(args, "test-token")

        self.assertEqual(schedule.call_count, 22)
        self.assertEqual(claimed, [live, boards[0], *boards[2:], boards[0], boards[2]])
        self.assertEqual(published, claimed)
        self.assertEqual(attempted.count(live), len(claimed))
        self.assertEqual(attempted.count(held_board), 2)


if __name__ == "__main__":
    unittest.main()
