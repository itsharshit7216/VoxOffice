import * as React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AudioWave01Icon,
  CheckmarkBadge01Icon,
  Clock01Icon,
  Home01Icon,
  Logout01Icon,
  Settings01Icon,
  SparklesIcon,
  UnfoldMoreIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import type { AuthUser } from '@/types';

interface NavItem {
  title: string;
  url: string;
  icon: IconSvgElement;
}

const NAV_ITEMS: NavItem[] = [
  { title: 'Home', url: '/', icon: Home01Icon },
  { title: 'History', url: '/history', icon: Clock01Icon },
  { title: 'System', url: '/system', icon: Settings01Icon },
];

function getUserInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) || 'VB').toUpperCase();
}

function NavMain({ items }: { items: NavItem[] }) {
  const location = useLocation();
  const { setOpenMobile, isMobile } = useSidebar();

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Platform</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => {
          const active = location.pathname === item.url;
          return (
            <SidebarMenuItem key={item.url}>
              <SidebarMenuButton
                isActive={active}
                tooltip={item.title}
                render={
                  <Link
                    to={item.url}
                    onClick={() => {
                      if (isMobile) setOpenMobile(false);
                    }}
                  />
                }
              >
                <HugeiconsIcon icon={item.icon} size={23} strokeWidth={2} />
                <span className="group-data-[collapsible=icon]:hidden">{item.title}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function NavUser({
  user,
  onNavigate,
  onSignOut,
}: {
  user: AuthUser;
  onNavigate: (route: string) => void;
  onSignOut: () => void;
}) {
  const { isMobile } = useSidebar();
  const initials = getUserInitials(user.name);

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                tooltip={user.name}
                className="text-slate-800 data-[popup-open=true]:bg-sidebar-accent data-[popup-open=true]:text-sidebar-accent-foreground"
              />
            }
          >
            <Avatar className="h-8 w-8 rounded-lg border border-white/40">
              <AvatarFallback className="rounded-lg bg-[#7c5dfa]/85 text-white font-semibold">
                {initials}
              </AvatarFallback>
            </Avatar>
            <div className="grid flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:hidden">
              <span className="truncate font-medium text-slate-900">{user.name}</span>
              <span className="truncate text-[11px] text-slate-600">{user.email}</span>
            </div>
            <HugeiconsIcon
              icon={UnfoldMoreIcon}
              strokeWidth={2}
              className="ml-auto size-4 text-slate-600 group-data-[collapsible=icon]:hidden"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-[var(--radix-dropdown-menu-trigger-width)] min-w-56 rounded-xl"
            side={isMobile ? 'bottom' : 'right'}
            align="end"
            sideOffset={6}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1.5 py-1.5 text-left text-sm">
                  <Avatar className="h-8 w-8 rounded-lg border border-white/40">
                    <AvatarFallback className="rounded-lg bg-[#7c5dfa]/85 text-white font-semibold">
                      {initials}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium text-slate-900">{user.name}</span>
                    <span className="truncate text-[11px] text-slate-600">{user.email}</span>
                  </div>
                </div>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => onNavigate('/architecture')}>
                <HugeiconsIcon icon={SparklesIcon} strokeWidth={2} />
                <span>Supabase Sync Active</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => onNavigate('/system')}>
                <HugeiconsIcon icon={CheckmarkBadge01Icon} strokeWidth={2} />
                <span>Host Presets</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onNavigate('/system')}>
                <HugeiconsIcon icon={AudioWave01Icon} strokeWidth={2} />
                <span>Audio Preferences</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onNavigate('/history')}>
                <HugeiconsIcon icon={Clock01Icon} strokeWidth={2} />
                <span>History</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={onSignOut}>
                <HugeiconsIcon icon={Logout01Icon} strokeWidth={2} />
                <span>Log out</span>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export interface AppSidebarProps extends React.ComponentProps<typeof Sidebar> {
  user: AuthUser;
  onSignOut: () => void;
}

export function AppSidebar({
  user,
  onSignOut,
  ...props
}: AppSidebarProps) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();

  const handleNavigate = React.useCallback(
    (route: string) => {
      navigate(route);
      if (isMobile) setOpenMobile(false);
    },
    [navigate, isMobile, setOpenMobile]
  );

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader className="flex-row items-center justify-end group-data-[collapsible=icon]:justify-center">
        <SidebarTrigger className="h-10 w-10 shrink-0 rounded-lg glass-btn-secondary text-slate-800 hover:text-slate-950 [&_svg]:!h-[23px] [&_svg]:!w-[23px]" />
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={NAV_ITEMS} />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} onNavigate={handleNavigate} onSignOut={onSignOut} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
