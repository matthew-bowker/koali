// Fixture REFI models that exercise every element Koali writes.
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const g = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const TEXT = 'Hello 😀 world & <friends>\n"quoted" line two';

export function richModel() {
  return {
    name: 'Fixture & <Project> "one"',
    origin: 'Koali test',
    description: 'Line one\n\tindented line two',
    creatingUserGUID: U1,
    creationDateTime: '2026-01-02T03:04:05.678Z',
    users: [{ guid: U1, name: 'Ann' }, { guid: U2, name: 'Bob\tTab' }],
    codes: [
      { guid: g(1), name: 'Parent & child', color: '#E63946', description: 'desc', noteGuids: [g(50)], children: [
        { guid: g(2), name: 'Child\nwith newline', color: '#abc', children: [] },
      ] },
      { guid: g(3), name: 'Control\u0001char', color: '#457B9D', children: [] },
    ],
    variables: [{ guid: g(10), name: 'Age', type: 'Text' }],
    sources: [
      {
        type: 'text', guid: g(20), name: 'Interview 1', description: 'first', plainTextPath: `internal://${g(20)}.txt`,
        richTextPath: `internal://${g(21)}.docx`, textLength: [...TEXT].length,
        creatingUser: U1, creationDateTime: '2026-01-02T03:04:05Z',
        selections: [
          { guid: g(30), start: 0, end: 7, creatingUser: U1, creationDateTime: '2026-01-02T03:04:05Z',
            codings: [
              { guid: g(31), codeGuid: g(1), creatingUser: U1, creationDateTime: '2026-01-02T03:04:05Z' },
              { guid: g(32), codeGuid: g(2), creatingUser: U2, creationDateTime: '2026-01-02T03:04:06Z' },
            ], noteGuids: [g(51)] },
          { guid: g(33), start: 8, end: 13, creatingUser: U2, codings: [{ guid: g(34), codeGuid: g(3), creatingUser: U2 }] },
        ],
        noteGuids: [g(52)],
        variableValues: [{ variableGuid: g(10), type: 'Text', value: '42 & up' }],
      },
      {
        type: 'pdf', guid: g(40), name: 'Report.pdf', path: `internal://${g(40)}.pdf`, creatingUser: U1,
        representation: {
          type: 'text', guid: g(41), plainTextPath: `internal://${g(41)}.txt`, textLength: 100,
          selections: [{ guid: g(42), start: 5, end: 9, codings: [{ guid: g(43), codeGuid: g(1), creatingUser: U1 }] }],
        },
        variableValues: [{ variableGuid: g(10), type: 'Text', value: '30' }],
      },
    ],
    notes: [
      { guid: g(50), name: 'Code memo', plainTextContent: 'About the parent code', creatingUser: U1 },
      { guid: g(51), name: 'Segment note', plainTextContent: 'Multi\nline <note> & stuff', creatingUser: U2 },
      { guid: g(52), name: 'Doc note', plainTextContent: '', creatingUser: U1 },
      { guid: g(53), name: 'Standalone', plainTextContent: 'free memo' },
    ],
    links: [{ guid: g(60), direction: 'OneWay', originGUID: g(53), targetGUID: g(50) }],
    sets: [
      { guid: g(70), name: 'Theme A', description: 'a theme', memberCodes: [g(1), g(3)] },
      { guid: g(71), name: 'Group 1', memberSources: [g(20), g(40)] },
    ],
  };
}

export function codebookModel() {
  const m = richModel();
  return { origin: 'Koali test', codes: m.codes, sets: [{ guid: g(70), name: 'Theme A', memberCodes: [g(1), g(3)] }] };
}
