import { useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { useCallback, useState } from 'react';
import type { ConsoleDeviceSettings } from '../../adapter/repository/browserConsoleDeviceSettingsStorage';
import { ProjectSettingsModalScreen } from './adapter/presentation/ProjectSettingsModalScreen';
import { useConsoleDeviceSettings } from './adapter/repository/useConsoleDeviceSettings';
import { useProjectPreparationLimits } from './adapter/repository/useProjectPreparationLimits';

export const ProjectSettingsPage = () => {
  const { pjcode } = useParams({ from: '/projects/$pjcode/settings' });
  const navigate = useNavigate();
  const router = useRouter();
  const { settings, saveSettings } = useConsoleDeviceSettings();
  const {
    projects,
    isLoadingProjects,
    loadError,
    saveProjectPreparationLimits,
  } = useProjectPreparationLimits();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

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
    async (
      nextSettings: ConsoleDeviceSettings,
      projectInputs: Record<string, string>,
    ) => {
      setIsSaving(true);
      setSaveError(null);
      try {
        saveSettings(nextSettings);
        await saveProjectPreparationLimits(projectInputs);
        onClose();
      } catch (error: unknown) {
        console.error(error);
        setSaveError('Failed to save settings');
        setIsSaving(false);
      }
    },
    [onClose, saveProjectPreparationLimits, saveSettings],
  );

  return (
    <ProjectSettingsModalScreen
      settings={settings}
      projects={projects}
      isLoadingProjects={isLoadingProjects}
      isSaving={isSaving}
      onSave={onSave}
      onClose={onClose}
      error={saveError ?? loadError}
    />
  );
};
