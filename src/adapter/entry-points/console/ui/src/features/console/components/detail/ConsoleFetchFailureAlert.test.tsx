import { render } from '@testing-library/react';
import {
  CONSOLE_UNCONFIRMED_COPY_MESSAGE,
  ConsoleFetchFailureAlert,
} from './ConsoleFetchFailureAlert';

const rateLimit = 'API rate limit already exceeded';

describe('ConsoleFetchFailureAlert', () => {
  it('renders nothing when no read failed', () => {
    const { container, queryByRole } = render(
      <ConsoleFetchFailureAlert failures={[]} />,
    );
    expect(queryByRole('alert')).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it('states one section on its own when only that read failed', () => {
    const { getByRole } = render(
      <ConsoleFetchFailureAlert
        failures={[{ section: 'comments', message: rateLimit }]}
      />,
    );
    expect(getByRole('alert')).toHaveTextContent(
      `Failed to load comments: ${rateLimit}`,
    );
  });

  it('names every section of one shared cause on a single line', () => {
    const { getAllByRole, getByRole } = render(
      <ConsoleFetchFailureAlert
        failures={[
          { section: 'item state', message: rateLimit },
          { section: 'description', message: rateLimit },
          { section: 'comments', message: rateLimit },
        ]}
      />,
    );
    expect(getAllByRole('alert')).toHaveLength(1);
    expect(getByRole('alert').querySelectorAll('p')).toHaveLength(1);
    expect(getByRole('alert')).toHaveTextContent(
      `Failed to load item state, description and comments: ${rateLimit}`,
    );
  });

  it('says a saved copy is shown instead of a failed load for an unconfirmed copy', () => {
    const { getByRole } = render(
      <ConsoleFetchFailureAlert
        failures={[
          { section: 'comments', message: CONSOLE_UNCONFIRMED_COPY_MESSAGE },
          { section: 'description', message: CONSOLE_UNCONFIRMED_COPY_MESSAGE },
        ]}
      />,
    );
    expect(getByRole('alert')).toHaveTextContent(
      'Saved copy shown for comments and description: the latest is not confirmed by the server',
    );
    expect(getByRole('alert')).not.toHaveTextContent('Failed to load');
  });

  it('keeps distinct causes on their own lines inside the one alert', () => {
    const { getAllByRole, getByRole } = render(
      <ConsoleFetchFailureAlert
        failures={[
          { section: 'item state', message: rateLimit },
          { section: 'description', message: 'HTTP 500' },
          { section: 'comments', message: rateLimit },
        ]}
      />,
    );
    expect(getAllByRole('alert')).toHaveLength(1);
    const lines = Array.from(getByRole('alert').querySelectorAll('p')).map(
      (line) => line.textContent,
    );
    expect(lines).toEqual([
      `Failed to load item state and comments: ${rateLimit}`,
      'Failed to load description: HTTP 500',
    ]);
  });
});
