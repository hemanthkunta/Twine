import React from 'react';
import { MessageSquare, Settings } from 'lucide-react';

interface MobileBottomNavProps {
  activeTab: 'chats' | 'calls' | 'mesh' | 'settings';
  unreadCount: number;
  onSelectTab: (tab: 'chats' | 'calls' | 'mesh' | 'settings') => void;
  onOpenMeshRadar: () => void;
  onOpenSettings: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  unreadCount,
  onSelectTab,
  onOpenMeshRadar,
  onOpenSettings,
}) => {
  const handleTabClick = (tab: 'chats' | 'calls' | 'mesh' | 'settings') => {
    if ('vibrate' in navigator) navigator.vibrate(15);
    onSelectTab(tab);
    if (tab === 'mesh') onOpenMeshRadar();
    if (tab === 'settings') onOpenSettings();
  };

  return (
    <nav className="md:hidden flex items-center justify-around h-14 bg-theme-sidebar/95 backdrop-blur-xl border-t border-theme px-2 z-40 select-none safe-area-bottom" aria-label="Primary navigation">
      {/* 1. Chats Tab */}
      <button
        type="button"
        onClick={() => handleTabClick('chats')}
        aria-label="Chats"
        aria-current={activeTab === 'chats' ? 'page' : undefined}
        className={`flex flex-col items-center justify-center flex-1 py-1 transition-all relative ${
          activeTab === 'chats' ? 'text-[#2f88ff]' : 'text-theme-secondary hover:text-theme-primary'
        }`}
      >
        <div className="relative">
          <MessageSquare className="w-5 h-5" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-2 px-1.5 py-0.2 bg-[#2f88ff] text-white text-[9px] font-bold rounded-full border border-theme">
              {unreadCount}
            </span>
          )}
        </div>
        <span className="text-[10px] font-semibold mt-0.5">Chats</span>
      </button>

      {/* 2. Settings Tab */}
      <button
        type="button"
        onClick={() => handleTabClick('settings')}
        aria-label="Settings"
        aria-current={activeTab === 'settings' ? 'page' : undefined}
        className={`flex flex-col items-center justify-center flex-1 py-1 transition-all ${
          activeTab === 'settings' ? 'text-[#3fc5f0]' : 'text-theme-secondary hover:text-theme-primary'
        }`}
      >
        <Settings className="w-5 h-5" />
        <span className="text-[10px] font-semibold mt-0.5">Settings</span>
      </button>
    </nav>
  );
};
