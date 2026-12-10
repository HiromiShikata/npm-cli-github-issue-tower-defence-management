import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type IssueCreateProjectDropdownProps = {
  pjcodes: string[];
  disabledPjcodes: string[];
  selectedPjcode: string;
  isDestinationSelected: boolean;
  disabled: boolean;
  onSelectDestination: () => void;
  onSelectProject: (pjcode: string) => void;
};

type MenuPosition = { top: number; left: number };

export const IssueCreateProjectDropdown = ({
  pjcodes,
  disabledPjcodes,
  selectedPjcode,
  isDestinationSelected,
  disabled,
  onSelectDestination,
  onSelectProject,
}: IssueCreateProjectDropdownProps) => {
  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isOpen = menuPosition !== null;

  useEffect(() => {
    if (!isOpen) return;
    const closeOnOutsideMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (
        menuRef.current?.contains(target) === true ||
        buttonRef.current?.contains(target) === true
      ) {
        return;
      }
      setMenuPosition(null);
    };
    document.addEventListener('mousedown', closeOnOutsideMouseDown);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideMouseDown);
    };
  }, [isOpen]);

  const toggleMenu = (): void => {
    if (!isDestinationSelected) {
      onSelectDestination();
      return;
    }
    if (isOpen || buttonRef.current === null) {
      setMenuPosition(null);
      return;
    }
    const rect = buttonRef.current.getBoundingClientRect();
    setMenuPosition({ top: rect.bottom + 4, left: rect.left });
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`console-task-create-dialog-option-button${isDestinationSelected ? ' console-task-create-dialog-option-button--selected' : ''}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-pressed={isDestinationSelected}
        aria-label="Project"
        title={`Project: ${selectedPjcode}`}
        disabled={disabled}
        onClick={toggleMenu}
      >
        {selectedPjcode} ▾
      </button>
      {menuPosition !== null &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Select project"
            className="console-tab-pjname-dropdown console-task-create-dialog-project-menu"
            style={{
              position: 'fixed',
              top: menuPosition.top,
              left: menuPosition.left,
            }}
          >
            {pjcodes.map((code) => (
              <button
                key={code}
                type="button"
                role="menuitem"
                className="console-tab-pjname-option"
                data-active={code === selectedPjcode ? 'true' : undefined}
                data-disabled={
                  disabledPjcodes.includes(code) ? 'true' : undefined
                }
                onClick={() => {
                  setMenuPosition(null);
                  onSelectProject(code);
                }}
              >
                {code}
                {disabledPjcodes.includes(code) && (
                  <span className="console-tab-pjname-disabled-label">
                    disabled
                  </span>
                )}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
};
