import { redditImageUrlFromError } from './reddit-image';

describe('redditImageUrlFromError', () => {
  it("reads the image out of Reddit's media viewer link", () => {
    const msg = 'ERROR: Unsupported URL: https://www.reddit.com/media?url=https%3A%2F%2Fi.redd.it%2Fabc123.jpeg';
    expect(redditImageUrlFromError(msg)).toBe('https://i.redd.it/abc123.jpeg');
  });

  it('takes a direct i.redd.it / preview.redd.it image link', () => {
    expect(redditImageUrlFromError('ERROR: Unsupported URL: https://i.redd.it/xyz.png\n')).toBe('https://i.redd.it/xyz.png');
    expect(redditImageUrlFromError('Unsupported URL: https://preview.redd.it/q.jpg?width=640&s=1'))
      .toBe('https://preview.redd.it/q.jpg?width=640&s=1');
  });

  it('ignores other errors and non-image links', () => {
    expect(redditImageUrlFromError('ERROR: [Reddit] 1y7b5o5: Account authentication is required')).toBeNull();
    expect(redditImageUrlFromError('ERROR: Unsupported URL: https://example.com/page')).toBeNull();
    expect(redditImageUrlFromError('ERROR: Unsupported URL: https://v.redd.it/abc')).toBeNull();
    expect(redditImageUrlFromError('')).toBeNull();
  });
});
