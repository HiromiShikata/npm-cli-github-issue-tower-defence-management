import { useNavigate, useParams } from '@tanstack/react-router';
import { useCallback, useState } from 'react';
import { useConsoleDeviceSettings } from '../../adapter/repository/useConsoleDeviceSettings';
import { PROJECT_TAB_URL_SEGMENTS } from '../../domain/ProjectTabUrlSegment';
import { ProjectSettingsModalScreen } from './adapter/presentation/ProjectSettingsModalScreen';

export const ProjectSettingsPage = () => {
  const { pjcode } = useParams({ strict: false });
  const navigate = useNavigate();
  const { settings, saveSettings } = useConsoleDeviceSettings();
  const [error, setError] = useState<string | null>(null);
  const onClose = useCallback(() => {
    const returnSegment = sessionStorage.getItem('tdpm-settings-return');
    sessionStorage.removeItem('tdpm-settings-return');
    void navigate({
      to: '/projects/$pjcode/$tabSegment',
      params: {
        pjcode: pjcode ?? '',
        tabSegment: returnSegment ?? PROJECT_TAB_URL_SEGMENTS.TodoByHuman,
      },
    });
  }, [navigate, pjcode]);
  const onSave = useCallback(
    (nextSettings: Parameters<typeof saveSettings>[0]) => {
      try {
        saveSettings(nextSettings);
        onClose();
      } catch {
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
