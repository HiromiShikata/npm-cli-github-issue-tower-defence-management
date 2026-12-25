import { useEffect } from 'react';
import { readStoredConsoleVersionValue } from '../../adapter/repository/browserConsoleVersionStorage';
import { Heading } from '../../shared/ui/Heading';
import { decideConsoleVersionRootStartupRedirect } from '../../usecase/consoleVersionRootStartupRedirect';

export function AppPage() {
  useEffect(() => {
    const redirectTimer = window.setTimeout(() => {
      const redirectPath = decideConsoleVersionRootStartupRedirect(
        readStoredConsoleVersionValue(),
      );
      if (redirectPath !== null) window.location.replace(redirectPath);
    });
    return () => window.clearTimeout(redirectTimer);
  }, []);

  return <Heading>TDPM Console V2</Heading>;
}
