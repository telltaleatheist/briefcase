import { inSidePanelOrder } from './side-panel-order';

describe('inSidePanelOrder', () => {
  it('lists by start time and keeps the incoming order for rows that start together', () => {
    const rows = [
      { id: 'late', startTime: 300 },
      { id: 'tie-1', startTime: 100 },
      { id: 'early', startTime: 5 },
      { id: 'tie-2', startTime: 100 },
    ];
    expect(inSidePanelOrder(rows).map(r => r.id)).toEqual(['early', 'tie-1', 'tie-2', 'late']);
  });

  it('leaves the list it was given alone', () => {
    const rows = [{ startTime: 2 }, { startTime: 1 }];
    inSidePanelOrder(rows);
    expect(rows.map(r => r.startTime)).toEqual([2, 1]);
  });
});
