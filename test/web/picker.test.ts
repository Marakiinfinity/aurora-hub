import { describe, expect, it } from 'vitest';
import { filterOptions, type PickerOption, typedExtra } from '../../web/src/pickerFilter.js';

const epics: PickerOption[] = [
  { value: '5406', label: 'Avatar crashes, part 2', prefix: '#5406' },
  { value: '903', label: '1.0 HUDs', prefix: '#903' },
  { value: '5424', label: 'Chat window: history and search', prefix: '#5424' },
  { value: '1903', label: 'Inventory window', prefix: '#1903' },
];
const labels: PickerOption[] = ['render-pipeline', 'ui', 'render', 'good first issue'].map((l) => ({
  value: l,
  label: l,
}));
const values = (o: PickerOption[]) => o.map((x) => x.value);

describe('filterOptions', () => {
  it('shows every choice, in their order, when nothing is typed', () => {
    expect(values(filterOptions(epics, '  '))).toEqual(['5406', '903', '5424', '1903']);
  });

  it('finds an epic by its number, with or without #, those starting with it first', () => {
    expect(values(filterOptions(epics, '903'))).toEqual(['903', '1903']);
    expect(values(filterOptions(epics, '#903'))).toEqual(['903']);
    expect(values(filterOptions(epics, '54'))).toEqual(['5406', '5424']);
  });

  it('finds a name by any of its words, in any order and case', () => {
    expect(values(filterOptions(epics, 'search CHAT'))).toEqual(['5424']);
    expect(values(filterOptions(epics, 'window'))).toEqual(['5424', '1903']);
    expect(values(filterOptions(epics, 'nothing like it'))).toEqual([]);
  });

  it('puts the name typed in full first, so Enter never takes a longer one', () => {
    expect(values(filterOptions(labels, 'render'))).toEqual(['render', 'render-pipeline']);
    // Otherwise in their own order.
    expect(values(filterOptions(labels, 'i'))).toEqual(['render-pipeline', 'ui', 'good first issue']);
  });
});

describe('typedExtra', () => {
  it('offers a typed name no choice has, as typed', () => {
    expect(typedExtra(labels, ' crash-triaged ')).toEqual({ add: { value: 'crash-triaged', label: 'crash-triaged' } });
    expect(typedExtra(labels, '  ')).toBeNull();
  });

  it('offers nothing more for a name a choice has, in any case', () => {
    expect(typedExtra(labels, 'UI')).toBeNull();
  });

  it('says a name already added is, rather than offering to add it again', () => {
    const left = labels.filter((o) => o.value !== 'ui');
    expect(typedExtra(left, 'UI', ['ui'])).toEqual({ taken: 'ui' });
    expect(typedExtra(left, 'uix', ['ui'])).toEqual({ add: { value: 'uix', label: 'uix' } });
  });
});
