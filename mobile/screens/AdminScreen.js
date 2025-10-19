import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, ActivityIndicator, FlatList, ScrollView, RefreshControl, TouchableOpacity, Alert, TextInput, Platform, Modal } from 'react-native';
import { Picker } from '@react-native-picker/picker';
import { useIsFocused } from '@react-navigation/native';
import { useAuth0 } from '@auth0/auth0-react';
import { useAccess } from '../auth/AccessContext';

const API_BASE = (process.env.EXPO_PUBLIC_API_BASE || 'http://localhost:3000').replace(/\/+$/, '');
const AUDIENCE = 'https://thryveclubs.pro/api';
const SCOPE = 'openid profile email offline_access';

const cardStyle = {
  backgroundColor: '#ffffff',
  borderRadius: 12,
  borderWidth: 1,
  borderColor: '#e2e8f0',
  padding: 14,
  marginBottom: 12,
  shadowColor: '#0f172a',
  shadowOpacity: 0.05,
  shadowRadius: 6,
  shadowOffset: { width: 0, height: 2 },
};

const membershipRowStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'space-between',
  paddingVertical: 10,
  borderTopWidth: 1,
  borderColor: '#f1f5f9',
};

const roleBadgeStyle = {
  paddingVertical: 4,
  paddingHorizontal: 8,
  borderRadius: 6,
  backgroundColor: '#e2e8f0',
  color: '#1e293b',
  fontWeight: '600',
  fontSize: 12,
};

const buttonBaseStyle = {
  paddingVertical: 8,
  paddingHorizontal: 14,
  borderRadius: 8,
};

const managerButtonStyle = {
  ...buttonBaseStyle,
  backgroundColor: '#2563eb',
};

const memberButtonStyle = {
  ...buttonBaseStyle,
  backgroundColor: '#0f766e',
};

const disabledButtonStyle = {
  ...buttonBaseStyle,
  backgroundColor: '#94a3b8',
};

const dangerButtonStyle = {
  ...buttonBaseStyle,
  backgroundColor: '#dc2626',
};

const dangerDisabledButtonStyle = {
  ...buttonBaseStyle,
  backgroundColor: '#fca5a5',
};

const filterInputStyle = {
  borderWidth: 1,
  borderColor: '#cbd5f5',
  borderRadius: 8,
  paddingVertical: 8,
  paddingHorizontal: 10,
  color: '#0f172a',
  backgroundColor: '#f8fafc',
};

const filterChipStyle = {
  paddingVertical: 6,
  paddingHorizontal: 12,
  borderRadius: 16,
  borderWidth: 1,
  borderColor: '#cbd5f5',
  marginRight: 8,
  marginBottom: 8,
  backgroundColor: '#f8fafc',
};

const filterChipActiveStyle = {
  ...filterChipStyle,
  backgroundColor: '#2563eb',
  borderColor: '#2563eb',
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

const promptBoxStyle = {
  borderWidth: 1,
  borderColor: '#cbd5f5',
  borderRadius: 8,
  backgroundColor: '#f8fafc',
  padding: 12,
  marginTop: 8,
};

const promptTextStyle = {
  color: '#0f172a',
  fontSize: 13,
  lineHeight: 18,
  fontFamily: Platform.select({
    ios: 'Courier',
    android: 'monospace',
    default: 'monospace',
  }),
  ...(Platform.OS === 'web' ? { whiteSpace: 'pre-wrap' } : {}),
};

const PROMPT_GLOBAL_KEY = '__thryvePromptOverrides';

const promptMetaStyle = {
  color: '#64748b',
  marginTop: 4,
  fontSize: 12,
};

const promptEditorStyle = {
  borderWidth: 1,
  borderColor: '#cbd5f5',
  borderRadius: 8,
  backgroundColor: '#ffffff',
  padding: 12,
  marginTop: 8,
  minHeight: 140,
  textAlignVertical: 'top',
  fontSize: 13,
  lineHeight: 18,
  color: '#0f172a',
};

const promptResetButtonStyle = {
  ...buttonBaseStyle,
  backgroundColor: '#f3f4f6',
  alignSelf: 'flex-start',
  marginTop: 8,
};

const toSlug = (value) => {
  if (!value) return '';
  return value
    .toString()
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
};

const DateField = ({ value, onChange }) => {
  if (Platform.OS === 'web') {
    return (
      <input
        type="date"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        style={{
          ...filterInputStyle,
          width: '100%',
          fontSize: 14,
          lineHeight: '20px',
        }}
      />
    );
  }

  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder="YYYY-MM-DD"
      placeholderTextColor="#94a3b8"
      style={filterInputStyle}
      autoCapitalize="none"
    />
  );
};

export default function AdminScreen() {
  const { isLoading, isAuthenticated, getAccessTokenSilently } = useAuth0();
  const { siteRole } = useAccess();
  const isSuperAdmin = siteRole === 'super-admin';
  const isFocused = useIsFocused();

  const [usageData, setUsageData] = useState(null);
  const [usageLoading, setUsageLoading] = useState(true);
  const [prompts, setPrompts] = useState([]);
  const [promptsLoading, setPromptsLoading] = useState(true);
  const [promptsError, setPromptsError] = useState(false);
  const initialPromptDrafts =
    typeof window !== 'undefined' && window[PROMPT_GLOBAL_KEY] && typeof window[PROMPT_GLOBAL_KEY] === 'object'
      ? { ...window[PROMPT_GLOBAL_KEY] }
      : {};
  const [promptDrafts, setPromptDrafts] = useState(initialPromptDrafts);
  const [users, setUsers] = useState([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [rolePending, setRolePending] = useState({});
  const [deletePending, setDeletePending] = useState({});
  const [showCreateClubForm, setShowCreateClubForm] = useState(false);
  const [newClubName, setNewClubName] = useState('');
  const [newClubSlug, setNewClubSlug] = useState('');
  const [clubSlugTouched, setClubSlugTouched] = useState(false);
  const [createClubPending, setCreateClubPending] = useState(false);
  const [clubs, setClubs] = useState([]);
  const [clubsLoading, setClubsLoading] = useState(true);
  const [selectedClubId, setSelectedClubId] = useState(null);
  const [clubManagerVisible, setClubManagerVisible] = useState(false);
  const [membershipPending, setMembershipPending] = useState({});
  const [signupAllowlistMap, setSignupAllowlistMap] = useState({});
  const [signupAllowlistLoading, setSignupAllowlistLoading] = useState(false);
  const [signupAllowlistError, setSignupAllowlistError] = useState(null);
  const [signupAllowlistPending, setSignupAllowlistPending] = useState({});
  const [newSignupEmail, setNewSignupEmail] = useState('');
  const [userSearchTerm, setUserSearchTerm] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window[PROMPT_GLOBAL_KEY] = { ...promptDrafts };
    }
  }, [promptDrafts]);
  const defaultDateRange = useMemo(() => {
    const end = new Date();
    const endStr = end.toISOString().slice(0, 10);
    const start = new Date(end);
    start.setDate(start.getDate() - 7);
    const startStr = start.toISOString().slice(0, 10);
    return { start: startStr, end: endStr };
  }, []);
  const { start: defaultStartDate, end: defaultEndDate } = defaultDateRange;
  const [pendingFilters, setPendingFilters] = useState(() => ({ start: defaultStartDate, end: defaultEndDate, userId: 'all', models: [] }));
  const [activeFilters, setActiveFilters] = useState(() => ({ start: defaultStartDate, end: defaultEndDate, userId: 'all', models: [] }));

  const userFilterOptions = useMemo(() => {
    const options = [{ id: 'all', label: 'All Users' }];
    (users || []).forEach((u) => {
      options.push({
        id: String(u.id),
        label: u.name || u.email || `User #${u.id}`,
      });
    });
    return options;
  }, [users]);

  const availableModels = useMemo(() => {
    const list = Array.isArray(usageData?.available_models) ? usageData.available_models : [];
    return list.map((model) => String(model));
  }, [usageData?.available_models]);

  const pendingModelList = useMemo(
    () => (Array.isArray(pendingFilters.models) ? pendingFilters.models : []),
    [pendingFilters.models]
  );

  useEffect(() => {
    if (pendingFilters.userId === 'all') return;
    if (!userFilterOptions.some((opt) => opt.id === pendingFilters.userId)) {
      setPendingFilters((prev) => ({ ...prev, userId: 'all' }));
    }
  }, [pendingFilters.userId, userFilterOptions]);

  useEffect(() => {
    if (activeFilters.userId === 'all') return;
    if (!userFilterOptions.some((opt) => opt.id === activeFilters.userId)) {
      setActiveFilters((prev) => ({ ...prev, userId: 'all' }));
    }
  }, [activeFilters.userId, userFilterOptions]);

  useEffect(() => {
    setPendingFilters((prev) => {
      const current = Array.isArray(prev.models) ? prev.models : [];
      const filtered = current.filter((model) => availableModels.includes(model));
      if (filtered.length === current.length) return prev;
      return { ...prev, models: filtered };
    });
    setActiveFilters((prev) => {
      const current = Array.isArray(prev.models) ? prev.models : [];
      const filtered = current.filter((model) => availableModels.includes(model));
      if (filtered.length === current.length) return prev;
      return { ...prev, models: filtered };
    });
  }, [availableModels]);


  const authedFetch = useCallback(
    async (path, init = {}) => {
      const token = await getAccessTokenSilently({
        authorizationParams: { audience: AUDIENCE, scope: SCOPE },
      });
      const res = await fetch(`${API_BASE}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(init.headers || {}),
          Authorization: `Bearer ${token}`,
        },
      });
      const text = await res.text();
      let payload = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch (err) {
          payload = text;
        }
      }
      if (!res.ok) {
        const message = (payload && (payload.error || payload.detail)) || res.statusText;
        throw new Error(message || 'Request failed');
      }
      return payload;
    },
    [getAccessTokenSilently]
  );

  const fetchPrompts = useCallback(async () => {
    try {
      setPromptsLoading(true);
      setPromptsError(false);
      const data = await authedFetch('/admin/prompts');
      const items = Array.isArray(data?.items) ? data.items : [];
      setPrompts(items);
      const nextDrafts = {};
      items.forEach((item) => {
        if (item?.id) {
          const original =
            typeof item.content === 'string' ? item.content : JSON.stringify(item.content, null, 2);
          const overrides =
            typeof window !== 'undefined' && window[PROMPT_GLOBAL_KEY] && typeof window[PROMPT_GLOBAL_KEY] === 'object'
              ? window[PROMPT_GLOBAL_KEY]
              : null;
          if (overrides && overrides[item.id] !== undefined) {
            nextDrafts[item.id] = overrides[item.id];
          } else {
            nextDrafts[item.id] = original;
          }
        }
      });
      setPromptDrafts(nextDrafts);
    } catch (e) {
      console.error('Admin prompt fetch failed:', e);
      setPrompts([]);
      setPromptsError(true);
      setPromptDrafts({});
    } finally {
      setPromptsLoading(false);
    }
  }, [authedFetch]);

  const handlePromptDraftChange = useCallback((id, nextValue) => {
    setPromptDrafts((prev) => ({ ...prev, [id]: nextValue }));
  }, []);

  const handlePromptDraftReset = useCallback(
    (id) => {
      if (!id) return;
      const original = (prompts || []).find((item) => item?.id === id);
      const fallback =
        typeof original?.content === 'string'
          ? original.content
          : original?.content != null
          ? JSON.stringify(original.content, null, 2)
          : '';
      setPromptDrafts((prev) => ({ ...prev, [id]: fallback }));
    },
    [prompts]
  );

  const loadUsage = useCallback(
    async (filters = {}, options = {}) => {
      const { showSpinner = false } = options;
      try {
        if (showSpinner) setUsageLoading(true);

        const params = new URLSearchParams();
        const start = (filters.start || '').trim();
        const end = (filters.end || '').trim();
        const userId = (filters.userId || '').trim();
        const modelList = Array.isArray(filters.models) ? filters.models.filter((m) => typeof m === 'string' && m.trim()) : [];

        if (start) params.append('start', start);
        if (end) params.append('end', end);
        if (userId && userId !== 'all') params.append('user_ids', userId);
        modelList.forEach((model) => params.append('models', model));

        const query = params.toString() ? `?${params.toString()}` : '';
        const json = await authedFetch(`/admin/ai-usage${query}`);
        setUsageData(json);
      } catch (e) {
        console.error('Admin usage fetch failed:', e);
        setUsageData(null);
      } finally {
        if (showSpinner) setUsageLoading(false);
      }
    },
    [authedFetch]
  );

  const fetchUsers = useCallback(
    async (showSpinner = false) => {
      try {
        if (showSpinner) setUsersLoading(true);
        const userList = await authedFetch('/admin/users');
        setUsers(Array.isArray(userList) ? userList : []);
      } catch (e) {
        console.error('Admin user fetch failed:', e);
        setUsers([]);
      } finally {
        if (showSpinner) setUsersLoading(false);
      }
    },
    [authedFetch]
  );

  const loadClubs = useCallback(
    async () => {
      try {
        setClubsLoading(true);
        const list = await authedFetch('/admin/clubs');
        const safeList = Array.isArray(list) ? list : [];
        setClubs(safeList);
        setSelectedClubId((prev) => {
          if (prev && safeList.some((club) => club?.id === prev)) {
            return prev;
          }
          return safeList[0]?.id ?? null;
        });
      } catch (e) {
        console.error('Admin club fetch failed:', e);
        setClubs([]);
      } finally {
        setClubsLoading(false);
      }
    },
    [authedFetch]
  );

  const loadSignupAllowlist = useCallback(
    async (clubId, options = {}) => {
      const targetId = Number(clubId);
      if (!targetId || Number.isNaN(targetId)) return [];
      const { forceRefresh = false } = options;
      if (!forceRefresh && Array.isArray(signupAllowlistMap[targetId])) {
        return signupAllowlistMap[targetId];
      }
      setSignupAllowlistLoading(true);
      setSignupAllowlistError(null);
      try {
        const data = await authedFetch(`/admin/clubs/${targetId}/signup-allowlist`);
        const list = Array.isArray(data?.items) ? data.items : [];
        const normalized = list
          .map((item) => ({
            id: item?.id ?? null,
            email: String(item?.email || '').toLowerCase(),
            created_at: item?.created_at || null,
          }))
          .sort((a, b) => a.email.localeCompare(b.email));
        setSignupAllowlistMap((prev) => ({ ...prev, [targetId]: normalized }));
        return normalized;
      } catch (e) {
        console.error('Admin signup allowlist fetch failed:', e);
        setSignupAllowlistError(e?.message || 'Unable to load allowed signups.');
        return [];
      } finally {
        setSignupAllowlistLoading(false);
      }
    },
    [authedFetch, signupAllowlistMap]
  );

  useEffect(() => {
    if (!isAuthenticated || isLoading || !isSuperAdmin) return;
    fetchUsers(true);
  }, [isAuthenticated, isLoading, isSuperAdmin, fetchUsers]);

  useEffect(() => {
    if (!isAuthenticated || isLoading || !isSuperAdmin) return;
    fetchPrompts();
  }, [isAuthenticated, isLoading, isSuperAdmin, fetchPrompts]);

  useEffect(() => {
    if (!isAuthenticated || isLoading || !isSuperAdmin) return;
    loadUsage(activeFilters, { showSpinner: true });
  }, [isAuthenticated, isLoading, isSuperAdmin, activeFilters, loadUsage]);

  useEffect(() => {
    if (!isAuthenticated || isLoading || !isSuperAdmin) return;
    loadClubs();
  }, [isAuthenticated, isLoading, isSuperAdmin, loadClubs]);

  useEffect(() => {
    if (!isAuthenticated || isLoading || !isSuperAdmin || !isFocused) return;
    const tick = () => {
      loadUsage(activeFilters);
    };
    tick();
    const id = setInterval(tick, 10000);
    return () => clearInterval(id);
  }, [isAuthenticated, isLoading, isSuperAdmin, isFocused, activeFilters, loadUsage]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const tasks = [
        loadUsage(activeFilters),
        fetchUsers(false),
        loadClubs(),
        fetchPrompts(),
      ];
      if (selectedClubId) {
        tasks.push(loadSignupAllowlist(selectedClubId, { forceRefresh: true }));
      }
      await Promise.all(tasks);
    } finally {
      setRefreshing(false);
    }
  }, [loadUsage, fetchUsers, loadClubs, fetchPrompts, loadSignupAllowlist, activeFilters, selectedClubId]);

  const handleOpenClubManager = useCallback(async () => {
    if (!selectedClubId) {
      Alert.alert('Select a Club', 'Choose a club to manage before opening the member list.');
      return;
    }
    await Promise.all([
      fetchUsers(false),
      loadSignupAllowlist(selectedClubId, { forceRefresh: true }),
    ]);
    setUserSearchTerm('');
    setNewSignupEmail('');
    setSignupAllowlistError(null);
    setClubManagerVisible(true);
  }, [selectedClubId, fetchUsers, loadSignupAllowlist]);

  const handleCloseClubManager = useCallback(() => {
    setClubManagerVisible(false);
    setUserSearchTerm('');
    setNewSignupEmail('');
    setSignupAllowlistError(null);
    setSignupAllowlistPending({});
  }, []);

  const handleAddMember = useCallback(
    async (userId) => {
      if (!selectedClubId) return;
      const key = `${userId}:add`;
      setMembershipPending((prev) => ({ ...prev, [key]: true }));
      try {
        await authedFetch(`/admin/users/${userId}/memberships`, {
          method: 'PUT',
          body: JSON.stringify({ club_id: selectedClubId, role: 'member', make_primary: false }),
        });
        await fetchUsers(false);
      } catch (e) {
        console.error('Add club member failed:', e);
        Alert.alert('Error', e.message || 'Unable to add the user to this club.');
      } finally {
        setMembershipPending((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [authedFetch, selectedClubId, fetchUsers]
  );

  const handleRemoveMember = useCallback(
    async (userId) => {
      if (!selectedClubId) return;
      const key = `${userId}:remove`;
      setMembershipPending((prev) => ({ ...prev, [key]: true }));
      try {
        await authedFetch(`/admin/users/${userId}/memberships/${selectedClubId}`, {
          method: 'DELETE',
        });
        await fetchUsers(false);
      } catch (e) {
        console.error('Remove club member failed:', e);
        Alert.alert('Error', e.message || 'Unable to remove the user from this club.');
      } finally {
        setMembershipPending((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [authedFetch, selectedClubId, fetchUsers]
  );

  const handleToggleCreateClubForm = useCallback(() => {
    setShowCreateClubForm((prev) => {
      const next = !prev;
      if (!next) {
        setNewClubName('');
        setNewClubSlug('');
        setClubSlugTouched(false);
      } else {
        setNewClubSlug((current) => current || toSlug(newClubName));
      }
      return next;
    });
  }, [newClubName]);

  const handleCreateClub = useCallback(async () => {
    const name = newClubName.trim();
    const normalizedSlug = toSlug(newClubSlug || newClubName);

    if (!name) {
      Alert.alert('Club Name Required', 'Enter a name for the club before creating it.');
      return;
    }

    if (!normalizedSlug) {
      Alert.alert('Invalid Slug', 'Provide a slug using letters and numbers (dashes are allowed).');
      return;
    }

    setCreateClubPending(true);
    try {
      const created = await authedFetch('/admin/clubs', {
        method: 'POST',
        body: JSON.stringify({ name, slug: normalizedSlug }),
      });
      Alert.alert('Club Created', `${created?.name || name} is ready to use.`);
      await loadClubs();
      setNewClubName('');
      setNewClubSlug('');
      setClubSlugTouched(false);
      setShowCreateClubForm(false);
    } catch (e) {
      console.error('Club creation failed:', e);
      const detail = String(e?.message || '');
      if (detail === 'slug_exists') {
        Alert.alert('Slug Already In Use', 'Choose a different slug; each club requires a unique slug.');
      } else if (detail === 'invalid_slug') {
        Alert.alert('Invalid Slug', 'Provide a slug using letters and numbers (dashes are allowed).');
      } else {
        Alert.alert('Error', detail || 'Unable to create the club right now.');
      }
    } finally {
      setCreateClubPending(false);
    }
  }, [authedFetch, newClubName, newClubSlug, loadClubs]);

  const handleMembershipChange = useCallback(
    async (userId, clubId, nextRole) => {
      const key = `${userId}:${clubId}`;
      setRolePending((prev) => ({ ...prev, [key]: true }));
      try {
        const updated = await authedFetch(`/admin/users/${userId}/memberships`, {
          method: 'PUT',
          body: JSON.stringify({ club_id: clubId, role: nextRole }),
        });
        setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
        Alert.alert('Role Updated', 'Membership role updated successfully.');
      } catch (e) {
        console.error('Role update failed:', e);
        Alert.alert('Error', e.message || 'Unable to update role.');
      } finally {
        setRolePending((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [authedFetch]
  );

  const performDeleteUser = useCallback(
    async (userId, label) => {
      const key = String(userId);
      setDeletePending((prev) => ({ ...prev, [key]: true }));
      try {
        await authedFetch(`/admin/users/${userId}`, { method: 'DELETE' });
        setUsers((prev) => prev.filter((u) => u.id !== userId));
        setPendingFilters((prev) => (prev.userId === key ? { ...prev, userId: 'all' } : prev));
        setActiveFilters((prev) => (prev.userId === key ? { ...prev, userId: 'all' } : prev));
        Alert.alert('User Removed', `${label} has been removed from the platform.`);
      } catch (e) {
        console.error('User delete failed:', e);
        Alert.alert('Error', e.message || 'Unable to delete user.');
      } finally {
        setDeletePending((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [authedFetch]
  );

  const handleDeleteUser = useCallback(
    (user) => {
      if (!user) return;
      const label = user.name || user.email || `User #${user.id}`;

      const confirmDelete = () => performDeleteUser(user.id, label);

      if (Platform.OS === 'web') {
        const ok = typeof window !== 'undefined' ? window.confirm(`Remove ${label}? This action cannot be undone.`) : true;
        if (ok) confirmDelete();
        return;
      }

      Alert.alert(
        'Remove User',
        `Are you sure you want to remove ${label}? This action cannot be undone.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Remove', style: 'destructive', onPress: confirmDelete },
        ]
      );
    },
    [performDeleteUser]
  );

  const addSignupEmail = useCallback(
    async (clubId, email) => {
      const targetId = Number(clubId);
      if (!targetId || Number.isNaN(targetId)) return;
      const trimmedEmail = String(email || '').trim().toLowerCase();
      if (!EMAIL_REGEX.test(trimmedEmail)) {
        Alert.alert('Invalid Email', 'Enter a valid email address.');
        return;
      }
      const pendingKey = `add:${targetId}`;
      setSignupAllowlistPending((prev) => ({ ...prev, [pendingKey]: true }));
      try {
        setSignupAllowlistError(null);
        const created = await authedFetch(`/admin/clubs/${targetId}/signup-allowlist`, {
          method: 'POST',
          body: JSON.stringify({ email: trimmedEmail }),
        });
        setSignupAllowlistMap((prev) => {
          const existing = Array.isArray(prev[targetId]) ? prev[targetId] : [];
          const filtered = existing.filter((item) => item.email !== trimmedEmail);
          const next = [
            ...filtered,
            {
              id: created?.id ?? null,
              email: String(created?.email || trimmedEmail).toLowerCase(),
              created_at: created?.created_at || null,
            },
          ].sort((a, b) => a.email.localeCompare(b.email));
          return { ...prev, [targetId]: next };
        });
        setNewSignupEmail('');
      } catch (e) {
        console.error('Add signup allowlist entry failed:', e);
        Alert.alert('Error', e?.message || 'Unable to add allowed signup.');
      } finally {
        setSignupAllowlistPending((prev) => {
          const next = { ...prev };
          delete next[pendingKey];
          return next;
        });
      }
    },
    [authedFetch]
  );

  const removeSignupEmail = useCallback(
    async (clubId, email) => {
      const targetId = Number(clubId);
      if (!targetId || Number.isNaN(targetId)) return;
      const trimmedEmail = String(email || '').trim().toLowerCase();
      if (!trimmedEmail) return;
      const pendingKey = `remove:${targetId}:${trimmedEmail}`;
      setSignupAllowlistPending((prev) => ({ ...prev, [pendingKey]: true }));
      try {
        setSignupAllowlistError(null);
        await authedFetch(`/admin/clubs/${targetId}/signup-allowlist`, {
          method: 'DELETE',
          body: JSON.stringify({ email: trimmedEmail }),
        });
        setSignupAllowlistMap((prev) => {
          const existing = Array.isArray(prev[targetId]) ? prev[targetId] : [];
          const next = existing.filter((item) => item.email !== trimmedEmail);
          return { ...prev, [targetId]: next };
        });
      } catch (e) {
        console.error('Remove signup allowlist entry failed:', e);
        Alert.alert('Error', e?.message || 'Unable to remove allowed signup.');
      } finally {
        setSignupAllowlistPending((prev) => {
          const next = { ...prev };
          delete next[pendingKey];
          return next;
        });
      }
    },
    [authedFetch]
  );

  const sendSignupInvite = useCallback(
    async (clubId, email) => {
      const targetId = Number(clubId);
      if (!targetId || Number.isNaN(targetId)) return;
      const normalized = String(email || '').trim().toLowerCase();
      if (!normalized) return;
      const pendingKey = `invite:${targetId}:${normalized}`;
      setSignupAllowlistPending((prev) => ({ ...prev, [pendingKey]: true }));
      try {
        setSignupAllowlistError(null);
        const result = await authedFetch(`/admin/clubs/${targetId}/signup-allowlist/invite`, {
          method: 'POST',
          body: JSON.stringify({ email: normalized }),
        });
        const messageLines = [];
        if (result?.user_created) {
          messageLines.push('User account created.');
        }
        if (typeof result?.message === 'string') {
          messageLines.push(result.message.trim() || 'Invitation processed successfully.');
        } else if (result?.message?.message) {
          messageLines.push(String(result.message.message));
        } else {
          messageLines.push('Invitation processed successfully.');
        }
        Alert.alert('Invite Sent', messageLines.join('\n'));
      } catch (e) {
        console.error('Send signup invite failed:', e);
        Alert.alert('Error', e?.message || 'Unable to send invite.');
      } finally {
        setSignupAllowlistPending((prev) => {
          const next = { ...prev };
          delete next[pendingKey];
          return next;
        });
      }
    },
    [authedFetch]
  );

  const handleAddSignupEmail = useCallback(() => {
    if (!selectedClubId) {
      Alert.alert('Select a Club', 'Choose a club before adding allowed signups.');
      return;
    }
    addSignupEmail(selectedClubId, newSignupEmail);
  }, [selectedClubId, newSignupEmail, addSignupEmail]);

  const handleRemoveSignupEmail = useCallback(
    (email) => {
      if (!selectedClubId) return;
      const normalized = String(email || '').toLowerCase();
      const executeRemoval = () => removeSignupEmail(selectedClubId, normalized);
      if (Platform.OS === 'web') {
        const ok = typeof window !== 'undefined' ? window.confirm(`Remove ${normalized} from allowed signups?`) : true;
        if (ok) executeRemoval();
        return;
      }
      Alert.alert(
        'Remove Allowed Signup',
        `Remove ${normalized} from the allowed signup list for this club?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Remove', style: 'destructive', onPress: executeRemoval },
        ]
      );
    },
    [selectedClubId, removeSignupEmail]
  );

  const handleSendSignupInvite = useCallback(
    (email) => {
      if (!selectedClubId) {
        Alert.alert('Select a Club', 'Choose a club before sending invites.');
        return;
      }
      sendSignupInvite(selectedClubId, email);
    },
    [selectedClubId, sendSignupInvite]
  );

  const handleApplyFilters = useCallback(() => {
    const normalizedModels = Array.isArray(pendingFilters.models)
      ? pendingFilters.models.filter((model) => typeof model === 'string' && model.trim())
      : [];
    setActiveFilters({
      start: (pendingFilters.start || '').trim(),
      end: (pendingFilters.end || '').trim(),
      userId: pendingFilters.userId || 'all',
      models: Array.from(new Set(normalizedModels)),
    });
  }, [pendingFilters]);

  const handleResetFilters = useCallback(() => {
    const reset = { start: defaultStartDate, end: defaultEndDate, userId: 'all', models: [] };
    setPendingFilters(reset);
    setActiveFilters(reset);
  }, [defaultStartDate, defaultEndDate]);

  const hasTZ = useCallback((s) => /Z|[\+\-]\d{2}:?\d{2}$/i.test(String(s || '')), []);
  const isDateOnly = useCallback((s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')), []);
  const normalizeFraction = useCallback((s) => String(s || '').replace(/(\.\d{3})\d+/, '$1'), []);
  const parseLocal = useCallback(
    (s) => {
      if (!s) return null;
      const str = String(s).trim();
      if (isDateOnly(str)) return new Date(`${str}T00:00:00`);
      if (hasTZ(str)) return new Date(str);
      const withT = str.includes('T') ? str : str.replace(' ', 'T');
      return new Date(normalizeFraction(withT));
    },
    [hasTZ, isDateOnly, normalizeFraction]
  );

  const formatLocalDateTime = useCallback(
    (s) => {
      const d = parseLocal(s);
      if (!d || Number.isNaN(d.getTime())) return '—';
      return d.toLocaleString(undefined, {
        month: 'short',
        day: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    },
    [parseLocal]
  );

  const formatLocalDate = useCallback(
    (s) => {
      const d = parseLocal(s);
      if (!d || Number.isNaN(d.getTime())) return '—';
      return d.toLocaleDateString(undefined, { month: 'short', day: '2-digit', year: 'numeric' });
    },
    [parseLocal]
  );

  const formatNumber = useCallback((value) => {
    const num = Number(value || 0);
    if (Number.isNaN(num)) return '0';
    return num.toLocaleString();
  }, []);

  const formatCurrency = useCallback((value) => {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '$0.00';
    return num.toLocaleString(undefined, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
  }, []);

  const selectedClub = useMemo(() => {
    if (!selectedClubId) return null;
    return clubs.find((club) => club?.id === selectedClubId) || null;
  }, [clubs, selectedClubId]);

  const clubMembers = useMemo(() => {
    if (!selectedClubId) return [];
    return (users || [])
      .map((user) => {
        const membership = (user?.memberships || []).find((m) => m?.club_id === selectedClubId);
        if (!membership) return null;
        return { ...user, membership };
      })
      .filter(Boolean)
      .sort((a, b) => {
        const labelA = (a.name || a.email || '').toLowerCase();
        const labelB = (b.name || b.email || '').toLowerCase();
        return labelA.localeCompare(labelB);
      });
  }, [users, selectedClubId]);

  const clubNonMembers = useMemo(() => {
    if (!selectedClubId) return [];
    return (users || [])
      .filter((user) => !(user?.memberships || []).some((m) => m?.club_id === selectedClubId))
      .sort((a, b) => {
        const labelA = (a.name || a.email || '').toLowerCase();
        const labelB = (b.name || b.email || '').toLowerCase();
        return labelA.localeCompare(labelB);
      });
  }, [users, selectedClubId]);

  const filteredAvailableUsers = useMemo(() => {
    const term = userSearchTerm.trim().toLowerCase();
    if (!term) return clubNonMembers;
    return clubNonMembers.filter((user) => {
      const haystack = `${user?.name || ''} ${user?.email || ''}`.toLowerCase();
      return haystack.includes(term);
    });
  }, [clubNonMembers, userSearchTerm]);

  const roleLabel = useCallback((role) => (role === 'manager' ? 'Manager' : 'Member'), []);

  const signupAllowlist = useMemo(() => {
    if (!selectedClubId) return [];
    const list = signupAllowlistMap[selectedClubId];
    return Array.isArray(list) ? list : [];
  }, [selectedClubId, signupAllowlistMap]);

  const trimmedSignupEmail = newSignupEmail.trim();
  const normalizedSignupEmail = trimmedSignupEmail.toLowerCase();
  const isSignupEmailValid = EMAIL_REGEX.test(trimmedSignupEmail);
  const addSignupBusy = selectedClubId ? !!signupAllowlistPending[`add:${selectedClubId}`] : false;
  const signupEmailAlreadyPresent = normalizedSignupEmail
    ? signupAllowlist.some((entry) => entry?.email === normalizedSignupEmail)
    : false;

  if (!isAuthenticated) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Text>Please sign in to view admin tools.</Text>
      </View>
    );
  }

  if (!siteRole && !isLoading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator size="large" />
      </View>
    );
  }

  if (!isSuperAdmin) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <View style={{ ...cardStyle, maxWidth: 420, alignItems: 'center' }}>
          <Text style={{ fontSize: 18, fontWeight: '700', marginBottom: 8 }}>Access Restricted</Text>
          <Text style={{ textAlign: 'center', color: '#475569' }}>
            The Admin dashboard is available to super-admins only. Contact a site administrator if you believe this is an error.
          </Text>
        </View>
      </View>
    );
  }

  const appliedFilters = usageData?.filters || {};
  const summaryStart = appliedFilters.start || activeFilters.start;
  const summaryEnd = appliedFilters.end || activeFilters.end;
  let summaryUserLabel = 'All Users';
  if (Array.isArray(appliedFilters.user_ids) && appliedFilters.user_ids.length) {
    if (appliedFilters.user_ids.length === 1) {
      const idStr = String(appliedFilters.user_ids[0]);
      const match = userFilterOptions.find((opt) => opt.id === idStr);
      summaryUserLabel = match ? match.label : `User #${idStr}`;
    } else {
      summaryUserLabel = 'Selected users';
    }
  } else if (activeFilters.userId && activeFilters.userId !== 'all') {
    const match = userFilterOptions.find((opt) => opt.id === activeFilters.userId);
    summaryUserLabel = match ? match.label : 'Selected users';
  }

  const appliedModelFilters = Array.isArray(appliedFilters.models) ? appliedFilters.models : [];
  let summaryModelLabel = 'All Models';
  if (appliedModelFilters.length === 1) {
    summaryModelLabel = appliedModelFilters[0];
  } else if (appliedModelFilters.length > 1) {
    summaryModelLabel = `${appliedModelFilters.length} Models`;
  } else {
    const activeModelFilters = Array.isArray(activeFilters.models) ? activeFilters.models : [];
    if (activeModelFilters.length === 1) {
      summaryModelLabel = activeModelFilters[0];
    } else if (activeModelFilters.length > 1) {
      summaryModelLabel = `${activeModelFilters.length} Models`;
    }
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1, padding: 12 }}
        contentContainerStyle={{ paddingBottom: 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
      >
        <Text style={{ fontSize: 18, fontWeight: '700', marginBottom: 12 }}>Admin Dashboard</Text>

        <View style={{ ...cardStyle, marginBottom: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={{ fontSize: 16, fontWeight: '600' }}>Club Management</Text>
              <Text style={{ color: '#475569', marginTop: 4 }}>
                Create clubs for new locations or properties. Slugs must be unique across all clubs.
              </Text>
            </View>
            <TouchableOpacity
              onPress={handleToggleCreateClubForm}
              disabled={createClubPending}
              style={{
                ...buttonBaseStyle,
                backgroundColor: createClubPending ? '#94a3b8' : '#0f172a',
                minWidth: 120,
                alignItems: 'center',
              }}
            >
              <Text style={{ color: '#fff', fontWeight: '600' }}>
                {showCreateClubForm ? 'Cancel' : 'New Club'}
              </Text>
            </TouchableOpacity>
          </View>

          {showCreateClubForm && (
            <View style={{ marginTop: 16 }}>
              <View style={{ marginBottom: 12 }}>
                <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 6 }}>Club Name</Text>
                <TextInput
                  value={newClubName}
                  onChangeText={(text) => {
                    setNewClubName(text);
                    if (!clubSlugTouched) {
                      setNewClubSlug(toSlug(text));
                    }
                  }}
                  editable={!createClubPending}
                  style={filterInputStyle}
                  placeholder="Eg, Lakeside Golf Club"
                  placeholderTextColor="#94a3b8"
                  autoCapitalize="words"
                />
              </View>

              <View style={{ marginBottom: 12 }}>
                <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 6 }}>Club Slug</Text>
                <TextInput
                  value={newClubSlug}
                  onChangeText={(text) => {
                    setClubSlugTouched(true);
                    setNewClubSlug(toSlug(text));
                  }}
                  editable={!createClubPending}
                  style={filterInputStyle}
                  placeholder="lakeside-golf"
                  placeholderTextColor="#94a3b8"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Text style={{ color: '#94a3b8', marginTop: 4 }}>
                  Used in URLs; letters, numbers, and dashes only.
                </Text>
              </View>

              <TouchableOpacity
                onPress={handleCreateClub}
                disabled={createClubPending}
                style={{
                  ...buttonBaseStyle,
                  backgroundColor: createClubPending ? '#94a3b8' : '#2563eb',
                  alignSelf: 'flex-start',
                }}
              >
                <Text style={{ color: '#fff', fontWeight: '600' }}>
                  {createClubPending ? 'Creating...' : 'Create Club'}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          <View style={{ marginTop: 20, paddingTop: 14, borderTopWidth: 1, borderColor: '#e2e8f0' }}>
            <Text style={{ fontSize: 15, fontWeight: '600', marginBottom: 6 }}>Manage Club Memberships</Text>
            <Text style={{ color: '#475569', marginBottom: 12 }}>
              Select a club to review its members, add new users, or remove existing ones.
            </Text>

            {clubsLoading ? (
              <ActivityIndicator size="small" />
            ) : clubs.length === 0 ? (
              <Text style={{ color: '#475569' }}>No clubs available yet. Create a club above to get started.</Text>
            ) : (
              <View>
                <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 6 }}>Club</Text>
                <View
                  style={{
                    borderWidth: 1,
                    borderColor: '#cbd5f5',
                    borderRadius: 8,
                    backgroundColor: '#f8fafc',
                    marginBottom: 12,
                    overflow: 'hidden',
                  }}
                >
                  <Picker
                    selectedValue={selectedClubId ?? ''}
                    onValueChange={(value) => {
                      if (value === '' || value === null || value === undefined) {
                        setSelectedClubId(null);
                        return;
                      }
                      const next = typeof value === 'string' ? Number(value) : value;
                      if (Number.isNaN(next)) {
                        setSelectedClubId(null);
                        return;
                      }
                      setSelectedClubId(next);
                    }}
                    enabled={!clubsLoading}
                  >
                    <Picker.Item label="Select a club" value="" />
                    {clubs.map((club) => (
                      <Picker.Item key={club?.id} label={club?.name || club?.slug || `Club #${club?.id}`} value={club?.id} />
                    ))}
                  </Picker>
                </View>

                {selectedClub ? (
                  <Text style={{ color: '#475569', marginBottom: 12 }}>
                    Members: {clubMembers.length}
                  </Text>
                ) : (
                  <Text style={{ color: '#94a3b8', marginBottom: 12 }}>Choose a club to enable member management.</Text>
                )}

                <TouchableOpacity
                  onPress={handleOpenClubManager}
                  disabled={!selectedClubId || usersLoading}
                  style={{
                    ...buttonBaseStyle,
                    backgroundColor: !selectedClubId || usersLoading ? '#94a3b8' : '#2563eb',
                    alignSelf: 'flex-start',
                  }}
                >
                  <Text style={{ color: '#fff', fontWeight: '600' }}>Manage Members</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </View>

        <View style={{ ...cardStyle, marginBottom: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '600', marginBottom: 6 }}>Assistant Prompts</Text>
          <Text style={{ color: '#475569', marginBottom: 12 }}>
            Review and adjust the prompts used by the assistant. Changes here are local and reset when you reload.
          </Text>
          {promptsLoading ? (
            <ActivityIndicator size="small" />
          ) : promptsError ? (
            <Text style={{ color: '#dc2626' }}>Unable to load prompts right now.</Text>
          ) : (prompts || []).length === 0 ? (
            <Text style={{ color: '#475569' }}>No prompts available.</Text>
          ) : (
            (prompts || []).map((prompt, index) => {
              const promptKey = String(prompt?.id || prompt?.label || index);
              const originalContent =
                typeof prompt?.content === 'string'
                  ? prompt.content
                  : prompt?.content != null
                  ? JSON.stringify(prompt?.content, null, 2)
                  : '';
              const draftContent =
                promptDrafts[promptKey] !== undefined ? promptDrafts[promptKey] : originalContent;
              const dirty = draftContent !== originalContent;
              const metaBits = [];
              if (prompt?.source) metaBits.push(`Source: ${prompt.source}`);
              if (prompt?.updated_at) {
                const formatted = formatLocalDateTime(prompt.updated_at);
                if (formatted && formatted !== '—') {
                  metaBits.push(`Last updated: ${formatted}`);
                }
              }
              return (
                <View key={promptKey} style={{ marginBottom: 16 }}>
                  <Text style={{ fontWeight: '600', color: '#0f172a' }}>{prompt?.label || prompt?.id}</Text>
                  {metaBits.length ? <Text style={promptMetaStyle}>{metaBits.join(' · ')}</Text> : null}
                  <TextInput
                    multiline
                    value={draftContent}
                    onChangeText={(text) => handlePromptDraftChange(promptKey, text)}
                    style={promptEditorStyle}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="Enter prompt text"
                    placeholderTextColor="#94a3b8"
                  />
                  {dirty ? (
                    <TouchableOpacity
                      onPress={() => handlePromptDraftReset(promptKey)}
                      style={promptResetButtonStyle}
                    >
                      <Text style={{ color: '#0f172a', fontWeight: '600' }}>Revert Changes</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              );
            })
          )}
        </View>

        <View style={{ ...cardStyle, marginBottom: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '600', marginBottom: 6 }}>Usage Filters</Text>
          <Text style={{ color: '#475569', marginBottom: 12 }}>
            Adjust the date range or focus on individual users to analyze platform-wide AI activity.
          </Text>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -6 }}>
            <View style={{ minWidth: 180, flex: 1, paddingHorizontal: 6, marginBottom: 12 }}>
              <Text style={{ color: '#475569', fontWeight: '600' }}>Start Date (YYYY-MM-DD)</Text>
              <DateField
                value={pendingFilters.start}
                onChange={(text) => setPendingFilters((prev) => ({ ...prev, start: text }))}
              />
            </View>
            <View style={{ minWidth: 180, flex: 1, paddingHorizontal: 6, marginBottom: 12 }}>
              <Text style={{ color: '#475569', fontWeight: '600' }}>End Date (YYYY-MM-DD)</Text>
              <DateField
                value={pendingFilters.end}
                onChange={(text) => setPendingFilters((prev) => ({ ...prev, end: text }))}
              />
            </View>
          </View>

          <View style={{ marginTop: 4 }}>
            <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 6 }}>User Filter</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {userFilterOptions.map((option) => {
                const active = pendingFilters.userId === option.id;
                return (
                  <TouchableOpacity
                    key={`filter-user-${option.id}`}
                    onPress={() => setPendingFilters((prev) => ({ ...prev, userId: option.id }))}
                    style={active ? filterChipActiveStyle : filterChipStyle}
                  >
                    <Text style={{ color: active ? '#fff' : '#1e293b', fontWeight: '600' }}>{option.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <View style={{ marginTop: 12 }}>
            <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 6 }}>Model Filter</Text>
            {availableModels.length === 0 ? (
              <Text style={{ color: '#94a3b8' }}>No model usage found for the selected date/user filters.</Text>
            ) : (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                <TouchableOpacity
                  key="filter-model-all"
                  onPress={() => toggleModelFilter('__ALL__')}
                  style={pendingModelList.length === 0 ? filterChipActiveStyle : filterChipStyle}
                >
                  <Text style={{ color: pendingModelList.length === 0 ? '#fff' : '#1e293b', fontWeight: '600' }}>All Models</Text>
                </TouchableOpacity>
                {availableModels.map((model) => {
                  const active = pendingModelList.includes(model);
                  return (
                    <TouchableOpacity
                      key={`filter-model-${model}`}
                      onPress={() => toggleModelFilter(model)}
                      style={active ? filterChipActiveStyle : filterChipStyle}
                    >
                      <Text style={{ color: active ? '#fff' : '#1e293b', fontWeight: '600' }}>{model}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
          </View>

          <View style={{ flexDirection: 'row', marginTop: 16 }}>
            <TouchableOpacity
              style={{ ...buttonBaseStyle, backgroundColor: '#2563eb', marginRight: 8 }}
              onPress={handleApplyFilters}
            >
              <Text style={{ color: '#fff', fontWeight: '600' }}>Apply Filters</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ ...buttonBaseStyle, backgroundColor: '#f3f4f6' }}
              onPress={handleResetFilters}
            >
              <Text style={{ color: '#0f172a', fontWeight: '600' }}>Reset</Text>
            </TouchableOpacity>
          </View>

          <Text style={{ color: '#64748b', marginTop: 12 }}>
            Showing data {summaryStart ? `from ${summaryStart}` : 'from the beginning'}
            {summaryEnd ? ` to ${summaryEnd}` : ''} · {summaryUserLabel} · Models: {summaryModelLabel}
          </Text>
        </View>

        <View style={cardStyle}>
          <Text style={{ fontSize: 16, fontWeight: '600', marginBottom: 6 }}>AI Token Usage</Text>
          {usageLoading ? (
            <ActivityIndicator size="large" />
          ) : usageData ? (
            <View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -6 }}>
                {[
                  { label: 'Total Cost', value: usageData.overview?.total_cost, formatter: formatCurrency },
                  { label: 'Total Tokens', value: usageData.overview?.total_tokens, formatter: formatNumber },
                  { label: 'Input Tokens', value: usageData.overview?.total_input_tokens, formatter: formatNumber },
                  { label: 'Output Tokens', value: usageData.overview?.total_output_tokens, formatter: formatNumber },
                  { label: 'Total Conversations', value: usageData.overview?.total_conversations, formatter: formatNumber },
                  { label: 'Total Messages', value: usageData.overview?.total_messages, formatter: formatNumber },
                  { label: 'Active Users', value: usageData.overview?.distinct_users, formatter: formatNumber },
                ].map((metric, idx) => {
                  const displayValue = (metric.formatter || formatNumber)(metric.value);
                  return (
                    <View key={`metric-${idx}`} style={{ width: '50%', padding: 6 }}>
                      <View style={{ borderRadius: 10, backgroundColor: '#f8fafc', padding: 12, borderWidth: 1, borderColor: '#e2e8f0' }}>
                        <Text style={{ fontSize: 12, color: '#475569' }}>{metric.label}</Text>
                        <Text style={{ fontSize: 20, fontWeight: '700', color: '#0f172a' }}>{displayValue}</Text>
                      </View>
                    </View>
                  );
                })}
              </View>

              <View style={{ marginTop: 12 }}>
                <Text style={{ fontWeight: '600', marginBottom: 4 }}>Activity Window</Text>
                <Text style={{ color: '#475569' }}>
                  First: {formatLocalDateTime(usageData.overview?.first_message_at)}
                  {'\n'}Last: {formatLocalDateTime(usageData.overview?.last_message_at)}
                </Text>
              </View>

              <View style={{ marginTop: 14 }}>
                <Text style={{ fontWeight: '600', marginBottom: 6 }}>Daily Activity</Text>
                {(usageData.by_day || []).length === 0 ? (
                  <Text style={{ color: '#475569' }}>No recent activity.</Text>
                ) : (
                  <View style={{ backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#e2e8f0' }}>
                    <FlatList
                      data={usageData.by_day}
                      keyExtractor={(_, idx) => `${idx}`}
                      renderItem={({ item, index }) => (
                        <View
                          style={{
                            flexDirection: 'row',
                            paddingVertical: 8,
                            paddingHorizontal: 12,
                            borderTopWidth: index ? 1 : 0,
                            borderColor: '#f1f5f9',
                          }}
                        >
                          <View style={{ width: 140 }}>
                            <Text style={{ color: '#475569' }}>{formatLocalDate(item.day)}</Text>
                          </View>
                          <View style={{ flex: 1 }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                              <Text style={{ color: '#0f766e' }}>In: {formatNumber(item.input_tokens)}</Text>
                              <Text style={{ color: '#1d4ed8' }}>Out: {formatNumber(item.output_tokens)}</Text>
                              <Text style={{ color: '#1f2937' }}>Total: {formatNumber(item.total_tokens)}</Text>
                            </View>
                            <Text style={{ color: '#b91c1c', marginTop: 4, textAlign: 'right' }}>
                              Cost: {formatCurrency(item.total_cost)}
                            </Text>
                          </View>
                        </View>
                      )}
                    />
                  </View>
                )}
              </View>
            </View>
          ) : (
            <Text style={{ color: '#475569' }}>Unable to load usage statistics.</Text>
          )}
        </View>

        <View style={{ ...cardStyle, marginTop: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '600', marginBottom: 6 }}>Model Cost Breakdown</Text>
          {usageLoading ? (
            <ActivityIndicator size="large" />
          ) : (usageData?.models || []).length === 0 ? (
            <Text style={{ color: '#475569' }}>No model usage recorded for the selected filters.</Text>
          ) : (
            (usageData.models || []).map((model, idx) => (
              <View
                key={`model-cost-${model.model || 'unknown'}-${idx}`}
                style={{
                  paddingVertical: 10,
                  borderTopWidth: idx ? 1 : 0,
                  borderColor: '#e2e8f0',
                }}
              >
                <Text style={{ fontSize: 16, fontWeight: '600', color: '#0f172a' }}>{model.model || 'Unknown Model'}</Text>
                {!model.pricing_available && (
                  <Text style={{ color: '#b91c1c', marginTop: 2 }}>
                    Pricing not configured
                  </Text>
                )}
                <Text style={{ color: '#475569', marginTop: 4 }}>
                  Input Tokens: {formatNumber(model.input_tokens)} · Output Tokens: {formatNumber(model.output_tokens)}
                </Text>
                <Text style={{ color: '#475569', marginTop: 2 }}>
                  Total Tokens: {formatNumber(model.total_tokens)} · Assistant Messages: {formatNumber(model.assistant_messages)}
                </Text>
                <Text style={{ color: '#b91c1c', marginTop: 2 }}>
                  Cost: {formatCurrency(model.cost)} (Input: {formatCurrency(model.input_cost)} · Output: {formatCurrency(model.output_cost)})
                </Text>
              </View>
            ))
          )}
        </View>

        <View style={{ ...cardStyle, marginTop: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '600', marginBottom: 6 }}>Usage by User</Text>
          {usageLoading ? (
            <ActivityIndicator size="large" />
          ) : (usageData?.by_user || []).length === 0 ? (
            <Text style={{ color: '#475569' }}>No usage recorded for the selected filters.</Text>
          ) : (
            (usageData.by_user || []).map((row) => (
              <View
                key={`user-usage-${row.user_id}`}
                style={{
                  paddingVertical: 12,
                  borderTopWidth: 1,
                  borderColor: '#e2e8f0',
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                }}
              >
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={{ fontSize: 16, fontWeight: '600', color: '#0f172a' }}>{row.name || row.email || `User #${row.user_id}`}</Text>
                  <Text style={{ color: '#475569', marginTop: 2 }}>{row.email}</Text>
                  <Text style={{ color: '#64748b', marginTop: 4 }}>
                    Conversations: {formatNumber(row.total_conversations)} · Messages: {formatNumber(row.total_messages)}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ color: '#475569' }}>Input: {formatNumber(row.total_input_tokens)}</Text>
                  <Text style={{ color: '#475569' }}>Output: {formatNumber(row.total_output_tokens)}</Text>
                  <Text style={{ fontWeight: '700', color: '#0f172a', marginTop: 4 }}>Total: {formatNumber(row.total_tokens)}</Text>
                  <Text style={{ color: '#b91c1c', marginTop: 4 }}>Cost: {formatCurrency(row.total_cost)}</Text>
                </View>
              </View>
            ))
          )}
        </View>

        <View style={{ ...cardStyle, marginTop: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '600', marginBottom: 6 }}>Top Conversations</Text>
          {usageLoading ? (
            <ActivityIndicator size="large" />
          ) : (usageData?.top_conversations || []).length === 0 ? (
            <Text style={{ color: '#475569' }}>No conversations match the selected filters.</Text>
          ) : (
            (usageData.top_conversations || []).map((conv, idx) => (
              <View
                key={`top-conv-${conv.id}`}
                style={{
                  paddingVertical: 10,
                  borderTopWidth: idx ? 1 : 0,
                  borderColor: '#e2e8f0',
                }}
              >
                <Text style={{ fontSize: 16, fontWeight: '600', color: '#0f172a' }}>{conv.title || `Conversation ${conv.id}`}</Text>
                <Text style={{ color: '#64748b', marginTop: 2 }}>
                  Tokens: {formatNumber(conv.total_tokens)} · Messages: {formatNumber(conv.message_count)}
                </Text>
                <Text style={{ color: '#b91c1c', marginTop: 2 }}>
                  Cost: {formatCurrency(conv.total_cost)}
                </Text>
                <Text style={{ color: '#94a3b8', marginTop: 2 }}>
                  {conv.is_deleted ? 'Status: Deleted • ' : ''}
                  Started {formatLocalDateTime(conv.created_at)}
                  {conv.updated_at ? ` • Updated ${formatLocalDateTime(conv.updated_at)}` : ''}
                </Text>
              </View>
            ))
          )}
        </View>

        <View style={{ ...cardStyle, marginTop: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '600', marginBottom: 6 }}>Club Role Management</Text>
          <Text style={{ color: '#475569', marginBottom: 12 }}>
            Promote members to club managers or return them to standard access. Changes apply immediately across the platform.
          </Text>

          {usersLoading ? (
            <ActivityIndicator size="large" />
          ) : users.length === 0 ? (
            <Text style={{ color: '#475569' }}>No users found.</Text>
          ) : (
            users.map((user) => (
              <View key={user.id} style={{ ...cardStyle, marginBottom: 8, borderColor: '#dbeafe', backgroundColor: '#f8fbff' }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 16, fontWeight: '700', color: '#0f172a' }}>{user.name || 'Unnamed User'}</Text>
                    <Text style={{ color: '#475569', marginTop: 2 }}>{user.email || 'No email on file'}</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={{ ...roleBadgeStyle, backgroundColor: '#dbeafe', color: '#1d4ed8', marginBottom: 8 }}>
                      Site Role: {user.site_role === 'super-admin' ? 'Super Admin' : 'Staff'}
                    </Text>
                    <TouchableOpacity
                      disabled={!!deletePending[user.id]}
                      style={{
                        ...(deletePending[user.id] ? dangerDisabledButtonStyle : dangerButtonStyle),
                        alignSelf: 'flex-end',
                      }}
                      onPress={() => handleDeleteUser(user)}
                    >
                      <Text style={{ color: '#fff', fontWeight: '600' }}>
                        {deletePending[user.id] ? 'Removing...' : 'Remove User'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <View style={{ marginTop: 12 }}>
                  <Text style={{ fontWeight: '600', marginBottom: 4, color: '#1f2937' }}>Club Memberships</Text>
                  {user.memberships && user.memberships.length > 0 ? (
                    user.memberships.map((membership, index) => {
                      const key = `${user.id}:${membership.club_id}`;
                      const isManager = membership.role === 'manager';
                      const nextRole = isManager ? 'member' : 'manager';
                      const busy = !!rolePending[key];

                      const buttonStyle = busy
                        ? disabledButtonStyle
                        : isManager
                        ? memberButtonStyle
                        : managerButtonStyle;

                      const buttonText = busy
                        ? 'Saving...'
                        : isManager
                        ? 'Set to Staff'
                        : 'Promote to Manager';

                      return (
                        <View key={key} style={{ ...membershipRowStyle, borderTopWidth: index ? 1 : 0 }}>
                          <View style={{ flex: 1, paddingRight: 12 }}>
                            <Text style={{ fontWeight: '600', color: '#0f172a' }}>{membership.club_name || `Club #${membership.club_id}`}</Text>
                            <Text style={{ color: '#475569', marginTop: 2 }}>
                              Current role: {roleLabel(membership.role)}
                              {membership.is_primary ? ' • Primary' : ''}
                            </Text>
                          </View>
                          <TouchableOpacity
                            disabled={busy}
                            style={buttonStyle}
                            onPress={() => handleMembershipChange(user.id, membership.club_id, nextRole)}
                          >
                            <Text style={{ color: '#fff', fontWeight: '600' }}>{buttonText}</Text>
                          </TouchableOpacity>
                        </View>
                      );
                    })
                  ) : (
                    <Text style={{ color: '#475569' }}>No memberships assigned.</Text>
                  )}
                </View>
              </View>
            ))
          )}
        </View>
      </ScrollView>

      <Modal
        visible={clubManagerVisible}
        animationType="slide"
        transparent
        onRequestClose={handleCloseClubManager}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 16 }}>
          <View style={{ backgroundColor: '#fff', borderRadius: 12, maxHeight: '90%', padding: 16 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: '#0f172a' }}>
                {selectedClub ? `${selectedClub.name || selectedClub.slug || 'Club'} Members` : 'Club Members'}
              </Text>
              <TouchableOpacity onPress={handleCloseClubManager} style={{ padding: 4 }}>
                <Text style={{ color: '#2563eb', fontWeight: '600' }}>Close</Text>
              </TouchableOpacity>
            </View>

            {!selectedClub ? (
              <Text style={{ color: '#475569' }}>Select a club to manage members.</Text>
            ) : (
              <ScrollView style={{ maxHeight: '80%' }} contentContainerStyle={{ paddingBottom: 16 }}>
                <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 8 }}>
                  Current Members ({clubMembers.length})
                </Text>

                {usersLoading ? (
                  <ActivityIndicator size="small" />
                ) : clubMembers.length === 0 ? (
                  <Text style={{ color: '#475569', marginBottom: 16 }}>
                    This club has no members yet. Use the Add Users section below to assign members.
                  </Text>
                ) : (
                  clubMembers.map((member) => {
                    const label = member.name || member.email || `User #${member.id}`;
                    const subtitle = member.email || 'No email on file';
                    const removeKey = `${member.id}:remove`;
                    const busy = !!membershipPending[removeKey];
                    const isPrimary = !!member.membership?.is_primary;
                    return (
                      <View
                        key={`club-member-${selectedClub.id}-${member.id}`}
                        style={{
                          paddingVertical: 10,
                          borderBottomWidth: 1,
                          borderColor: '#e2e8f0',
                          flexDirection: 'row',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                        }}
                      >
                        <View style={{ flex: 1, paddingRight: 12 }}>
                          <Text style={{ fontWeight: '600', color: '#0f172a' }}>{label}</Text>
                          <Text style={{ color: '#475569', marginTop: 2 }}>{subtitle}</Text>
                          <Text style={{ color: '#64748b', marginTop: 2 }}>
                            Role: {roleLabel(member.membership?.role)}{isPrimary ? ' • Primary' : ''}
                          </Text>
                        </View>
                        <TouchableOpacity
                          disabled={busy}
                          onPress={() => {
                            const prompt = `Remove ${label} from ${selectedClub.name || 'this club'}?`;
                            const confirmRemove = () => handleRemoveMember(member.id);
                            if (Platform.OS === 'web') {
                              const ok = typeof window !== 'undefined' ? window.confirm(prompt) : true;
                              if (ok) {
                                confirmRemove();
                              }
                              return;
                            }
                            Alert.alert('Remove Member', prompt, [
                              { text: 'Cancel', style: 'cancel' },
                              { text: 'Remove', style: 'destructive', onPress: confirmRemove },
                            ]);
                          }}
                          style={{
                            ...(busy ? dangerDisabledButtonStyle : dangerButtonStyle),
                            paddingHorizontal: 12,
                          }}
                        >
                          <Text style={{ color: '#fff', fontWeight: '600' }}>{busy ? 'Removing...' : 'Remove'}</Text>
                        </TouchableOpacity>
                      </View>
                    );
                  })
                )}

                <View style={{ marginTop: 20 }}>
                  <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 8 }}>
                    Add Users ({filteredAvailableUsers.length})
                  </Text>
                  <TextInput
                    value={userSearchTerm}
                    onChangeText={setUserSearchTerm}
                    placeholder="Search by name or email"
                    placeholderTextColor="#94a3b8"
                    style={{ ...filterInputStyle, marginBottom: 12 }}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />

                  {filteredAvailableUsers.length === 0 ? (
                    <Text style={{ color: '#475569' }}>
                      No matching users found or everyone is already a member.
                    </Text>
                  ) : (
                    filteredAvailableUsers.slice(0, 25).map((user) => {
                      const label = user.name || user.email || `User #${user.id}`;
                      const subtitle = user.email || 'No email on file';
                      const addKey = `${user.id}:add`;
                      const busy = !!membershipPending[addKey];
                      return (
                        <View
                          key={`addable-user-${selectedClub.id}-${user.id}`}
                          style={{
                            paddingVertical: 10,
                            borderBottomWidth: 1,
                            borderColor: '#e2e8f0',
                            flexDirection: 'row',
                            justifyContent: 'space-between',
                            alignItems: 'flex-start',
                          }}
                        >
                          <View style={{ flex: 1, paddingRight: 12 }}>
                            <Text style={{ fontWeight: '600', color: '#0f172a' }}>{label}</Text>
                            <Text style={{ color: '#475569', marginTop: 2 }}>{subtitle}</Text>
                          </View>
                          <TouchableOpacity
                            disabled={busy}
                            onPress={() => handleAddMember(user.id)}
                            style={{
                              ...(busy ? disabledButtonStyle : memberButtonStyle),
                              paddingHorizontal: 12,
                            }}
                          >
                            <Text style={{ color: '#fff', fontWeight: '600' }}>{busy ? 'Adding...' : 'Add'}</Text>
                          </TouchableOpacity>
                        </View>
                      );
                    })
                  )}

                  {filteredAvailableUsers.length > 25 && (
                    <Text style={{ color: '#94a3b8', marginTop: 8 }}>
                      Showing first 25 matches. Refine your search to narrow results.
                    </Text>
                  )}
                </View>

                <View style={{ marginTop: 24 }}>
                  <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 8 }}>
                    Allowed Signups ({signupAllowlist.length})
                  </Text>
                  <Text style={{ color: '#64748b', marginBottom: 12 }}>
                    Email addresses listed here can receive invitations or complete sign-up for this club.
                  </Text>

                  {signupAllowlistLoading ? (
                    <ActivityIndicator size="small" />
                  ) : signupAllowlistError ? (
                    <Text style={{ color: '#dc2626' }}>{signupAllowlistError}</Text>
                  ) : signupAllowlist.length === 0 ? (
                    <Text style={{ color: '#475569' }}>No allowed signups configured yet.</Text>
                  ) : (
                    signupAllowlist.map((entry) => {
                      const email = entry?.email || '';
                      const removeKey = `remove:${selectedClub.id}:${email}`;
                      const busy = !!signupAllowlistPending[removeKey];
                      const inviteKey = `invite:${selectedClub.id}:${email}`;
                      const inviteBusy = !!signupAllowlistPending[inviteKey];
                      return (
                        <View
                          key={`signup-allow-${selectedClub.id}-${email}`}
                          style={{
                            paddingVertical: 10,
                            borderBottomWidth: 1,
                            borderColor: '#e2e8f0',
                            flexDirection: 'row',
                            justifyContent: 'space-between',
                            alignItems: 'flex-start',
                          }}
                        >
                          <View style={{ flex: 1, paddingRight: 12 }}>
                            <Text style={{ fontWeight: '600', color: '#0f172a' }}>{email}</Text>
                            {entry?.created_at ? (
                              <Text style={{ color: '#64748b', marginTop: 2 }}>
                                Added {formatLocalDateTime(entry.created_at)}
                              </Text>
                            ) : null}
                          </View>
                          <View style={{ flexDirection: 'row' }}>
                            <TouchableOpacity
                              disabled={inviteBusy}
                              onPress={() => handleSendSignupInvite(email)}
                              style={{
                                ...(inviteBusy ? disabledButtonStyle : memberButtonStyle),
                                paddingHorizontal: 12,
                                marginRight: 8,
                              }}
                            >
                              <Text style={{ color: '#fff', fontWeight: '600' }}>
                                {inviteBusy ? 'Sending...' : 'Send Invite'}
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              disabled={busy}
                              onPress={() => handleRemoveSignupEmail(email)}
                              style={{
                                ...(busy ? dangerDisabledButtonStyle : dangerButtonStyle),
                                paddingHorizontal: 12,
                              }}
                            >
                              <Text style={{ color: '#fff', fontWeight: '600' }}>{busy ? 'Removing...' : 'Remove'}</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      );
                    })
                  )}

                  <View style={{ marginTop: 16 }}>
                    <Text style={{ color: '#475569', fontWeight: '600', marginBottom: 6 }}>Add Email</Text>
                    <TextInput
                      value={newSignupEmail}
                      onChangeText={setNewSignupEmail}
                      placeholder="name@example.com"
                      placeholderTextColor="#94a3b8"
                      style={{ ...filterInputStyle, marginBottom: 8 }}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="email-address"
                      onSubmitEditing={() => {
                        if (isSignupEmailValid && !signupEmailAlreadyPresent && !addSignupBusy) {
                          handleAddSignupEmail();
                        }
                      }}
                    />
                    {signupEmailAlreadyPresent ? (
                      <Text style={{ color: '#dc2626', marginBottom: 8 }}>
                        This email is already on the allowed signup list.
                      </Text>
                    ) : null}
                    <TouchableOpacity
                      disabled={!isSignupEmailValid || signupEmailAlreadyPresent || addSignupBusy}
                      onPress={handleAddSignupEmail}
                      style={{
                        ...buttonBaseStyle,
                        backgroundColor:
                          !isSignupEmailValid || signupEmailAlreadyPresent || addSignupBusy ? '#94a3b8' : '#2563eb',
                        alignSelf: 'flex-start',
                      }}
                    >
                      <Text style={{ color: '#fff', fontWeight: '600' }}>
                        {addSignupBusy ? 'Adding...' : 'Add Email'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}
