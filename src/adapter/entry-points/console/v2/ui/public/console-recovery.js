(() => {
  const config = JSON.parse(
    document.getElementById('console-recovery-config')?.textContent ?? '{}',
  );
  const showRecovery = () => {
    const root = document.getElementById('root');
    if (!root || root.hasChildNodes()) return;
    const section = document.createElement('section');
    section.setAttribute('role', 'alert');
    section.style.cssText =
      'box-sizing:border-box;display:flex;min-height:100vh;flex-direction:column;align-items:center;justify-content:center;gap:24px;padding:24px;background:#0d1117;color:#e6edf3;text-align:center;font-family:ui-sans-serif,system-ui,sans-serif;';
    const heading = document.createElement('h1');
    heading.textContent = 'TDPM Console V2 could not be shown';
    heading.style.margin = '0';
    const actions = document.createElement('div');
    actions.style.cssText =
      'display:flex;max-width:100%;flex-wrap:wrap;justify-content:center;gap:12px;';
    const openV1 = document.createElement('button');
    openV1.type = 'button';
    openV1.textContent = 'Open V1';
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = 'Reload';
    openV1.addEventListener('click', () => {
      try {
        localStorage.setItem(config.storageKey, config.v1Value);
      } catch (error) {
        console.error(error);
      }
      const match = /^\/v2\/projects\/([^/]+)\/([^/]+)\/?$/.exec(
        location.pathname,
      );
      const path =
        match && config.tabSegments.includes(match[2])
          ? `/projects/${match[1]}/${match[2]}`
          : '/';
      location.assign(path);
    });
    reload.addEventListener('click', () => location.reload());
    actions.append(openV1, reload);
    section.append(heading, actions);
    root?.append(section);
  };
  window.addEventListener(
    'error',
    (event) => {
      const target = event.target;
      const error =
        event.error ??
        (target instanceof HTMLScriptElement
          ? new Error(`Failed to load script: ${target.src}`)
          : new Error('Console V2 failed to load'));
      console.error(error);
      showRecovery();
    },
    true,
  );
  window.addEventListener('unhandledrejection', (event) => {
    console.error(event.reason);
    showRecovery();
  });
})();
