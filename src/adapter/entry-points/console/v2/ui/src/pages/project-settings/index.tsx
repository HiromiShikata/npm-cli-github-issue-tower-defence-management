import { useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { useCallback, useState } from 'react';
import { ProjectSettingsModalScreen } from './adapter/presentation/ProjectSettingsModalScreen';
import { useConsoleDeviceSettings } from './adapter/repository/useConsoleDeviceSettings';

export const ProjectSettingsPage = () => {
  const { pjcode } = useParams({ from: '/projects/$pjcode/settings' });
  const navigate = useNavigate();
  const router = useRouter();
  const { settings, saveSettings } = useConsoleDeviceSettings();
  const [error, setError] = useState<string | null>(null);
  const onClose = useCallback(() => {
    if (router.history.canGoBack()) {
      router.history.back();
      return;
    }
    void navigate({
      to: '/projects/$pjcode/todo-by-human',
      params: { pjcode },
      replace: true,
    });
  }, [navigate, pjcode, router]);
  const onSave = useCallback(
    (nextSettings: Parameters<typeof saveSettings>[0]) => {
      try {
        saveSettings(nextSettings);
        onClose();
      } catch (storageError) {
        console.error(storageError);
        window.alert('Failed to save settings');
        setError('Failed to save settings');
      }
    },
    [onClose, saveSettings],
  );

  return (
    <ProjectSettingsModalScreen
      settings={settings}
      onSave={onSave}
      onClose={onClose}
      error={error}
    />
  );
};
