import React from 'react';
import { usePlatform } from '../context/PlatformContext';
import { Bot } from 'lucide-react';

export const AIAssistantFAB: React.FC = () => {
  const { currentPage, navigateTo } = usePlatform();

  if (currentPage === 'dashboard' || currentPage === 'settings' || currentPage === 'ai-assistant') {
    return null;
  }

  return (
    <button
      onClick={() => navigateTo('ai-assistant')}
      title="AI Assistant"
      className="workspace-button assistant-shortcut"
      aria-label="AI Assistant"
    >
      <Bot size={17} />
    </button>
  );
};
