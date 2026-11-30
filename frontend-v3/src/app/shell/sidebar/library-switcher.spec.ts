import { libraryVolume } from './library-switcher.component';

describe('libraryVolume', () => {
  it('names the external volume a library lives on', () => {
    expect(libraryVolume('/Volumes/Callisto/Libraries/Main')).toBe('Callisto');
  });

  it('names a Windows drive', () => {
    expect(libraryVolume('E:\\Briefcase\\Main')).toBe('E:');
  });

  it('is empty for the startup disk', () => {
    expect(libraryVolume('/Users/owen/Briefcase')).toBe('');
    expect(libraryVolume('')).toBe('');
  });
});
