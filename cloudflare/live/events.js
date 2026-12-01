export const LIVE_EVENTS = {
  wcc2026: {
    enabled: true,
    title: '2026 国际象棋棋王战',
    titleEn: '2026 World Chess Championship',
    tournamentId: 'qfkdt8mn',
    tournamentSlug: 'fide-world-chess-championship-2026',
    source: 'https://lichess.org/broadcast/fide-world-chess-championship-2026/game-1/xLgOJ6cb',
    startsAt: Date.parse('2026-11-24T15:00:00+01:00'),
    timeZone: 'Europe/Zurich',
    provider: 'lichess',
    showFrom: Date.parse('2026-11-21T15:00:00+01:00'),
    endsAt: Date.parse('2026-12-11T15:00:00+01:00'),
    hideAfter: Date.parse('2026-12-21T00:00:00+01:00'),
    retentionDays: 3,
    winPoints: 7.5,
    precompute: true,
    offsets: [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17],
    players: [
      { id: '14205483', name: '辛达罗夫', nameEn: 'Javokhir Sindarov' },
      { id: '46616543', name: '古克什', nameEn: 'Gukesh D' }
    ],
    roundIds: [
      'xLgOJ6cb', 'L3j03TZq', 'fnmEB1kH', 'wIwJtPqz', 'ueVpeXxW', 'b0ACq4LF', 'OZYNuhhF',
      'K9grUNXr', 'gBI5kKDi', 'NhfhTSep', 'bAU22Apj', 'vRbnvNEi', 'S4C6oJ1k', 'MDkKXuQD'
    ]
  }
};
