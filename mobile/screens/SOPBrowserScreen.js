// SOPBrowserScreen.js
import { useEffect, useState, useCallback } from 'react';
import { View, Text, TextInput, FlatList, ActivityIndicator, Keyboard, Alert, Pressable, Button, Platform, Modal } from 'react-native';
import styles from '../styles';
import { useAuth0 } from '@auth0/auth0-react';
import { useAccess } from '../auth/AccessContext';
// If you use Picker, keep it. If not needed, you can remove it.
// import { Picker } from '@react-native-picker/picker'; // optional

const API_BASE = process.env.EXPO_PUBLIC_API_BASE || 'https://thryveclubs.pro/api';
const AUDIENCE = 'https://thryveclubs.pro/api';
const SCOPE = 'openid profile email offline_access';

export default function SOPBrowserScreen() {
  const { isLoading, isAuthenticated, getAccessTokenSilently, loginWithRedirect } = useAuth0();
  const { setAccess, siteRole, memberships } = useAccess();

  const [clubId, setClubId] = useState(null);             // will be set from /auth/sync
  const [roles, setRoles] = useState(['All Roles']);      // DB-derived roles
  const [role, setRole] = useState('All Roles');
  const [query, setQuery] = useState('');
  const [sops, setSops] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editingSop, setEditingSop] = useState(null);
  const [editText, setEditText] = useState('');
  const [modalMode, setModalMode] = useState(null); // 'edit' | 'create' | null
  const [readOnly, setReadOnly] = useState(false);
  const [clubOptions, setClubOptions] = useState([]);

  const authedFetch = useCallback(async (path, init = {}) => {
    const token = await getAccessTokenSilently({
      authorizationParams: { audience: AUDIENCE, scope: SCOPE }
    });
    const res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers || {}),
        Authorization: `Bearer ${token}`,
      },
    });
    const raw = await res.text().catch(() => '');
    let payload = null;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        payload = raw;
      }
    }
    if (!res.ok) {
      const error = new Error(
        (payload && payload.error) || raw || `${res.status} ${res.statusText}`
      );
      error.status = res.status;
      error.body = payload;
      throw error;
    }
    return payload;
  }, [getAccessTokenSilently]);

  // 1) On mount, ensure we have a clubId from the user’s memberships
  useEffect(() => {
    (async () => {
      if (isLoading) return;
      if (!isAuthenticated) {
        await loginWithRedirect({ authorizationParams: { audience: AUDIENCE, scope: SCOPE } });
        return;
      }
      try {
        // Sync user & fetch memberships
        const data = await authedFetch('/auth/sync', { method: 'POST', body: JSON.stringify({}) });
        const nextMemberships = Array.isArray(data?.memberships) ? data.memberships : [];
        const normalizedSiteRole = (data?.site_role || data?.user?.site_role || 'member').toLowerCase();
        setAccess({ siteRole: normalizedSiteRole, memberships: nextMemberships });
        const managerClub = nextMemberships.find((m) => (m?.role || '').toLowerCase() === 'manager');
        const primary = managerClub || nextMemberships.find((m) => m.is_primary) || nextMemberships[0];
        if (!primary) {
          Alert.alert('No Club', 'Your account has no club memberships configured.');
          setClubId(null);
          setReadOnly(true);
        } else {
          setClubId(primary.club_id);
        }
      } catch (e) {
        console.error('auth/sync failed:', e);
        Alert.alert('Auth Error', 'Could not determine your club. Using default.');
        setClubId(null);
        setReadOnly(true);
      }
    })();
  }, [isLoading, isAuthenticated, authedFetch, loginWithRedirect, setAccess]);

  // 2) When we know clubId, load roles from DB
  useEffect(() => {
    if (!clubId) return;
    (async () => {
      try {
        const data = await authedFetch(`/roles?club_id=${encodeURIComponent(clubId)}`);
        setRoles(data && data.length ? data : ['All Roles']);
        if (!data?.includes(role)) setRole('All Roles'); // reset if role not present
      } catch (e) {
        console.error('Failed to fetch roles:', e);
        setRoles(['All Roles']);
      }
    })();
  }, [clubId, authedFetch]); // role not needed here

  // 3) Fetch SOPs from DB (no query) or via Qdrant (with query)
  const fetchSOPs = useCallback(async () => {
    if (!clubId) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.append('club_id', String(clubId));
      if (role && role !== 'All Roles') params.append('role', role);
      if (query) params.append('query', query); // with query => backend uses Qdrant

      const data = await authedFetch(`/sops?${params.toString()}`);
      setSops(Array.isArray(data) ? data : []);
    } catch (e) {
      console.error('Failed to fetch SOPs:', e);
      setSops([]);
      if (e?.status === 403) {
        setReadOnly(true);
        Alert.alert('Read Only', 'You can view SOPs but do not have permission to edit them for this club.');
      }
    } finally {
      setLoading(false);
    }
  }, [clubId, role, query, authedFetch]);

  useEffect(() => { fetchSOPs(); }, [fetchSOPs]);

  useEffect(() => {
    const unique = [];
    const seen = new Set();
    (memberships || []).forEach((m) => {
      if (!m?.club_id) return;
      if (seen.has(m.club_id)) return;
      seen.add(m.club_id);
      unique.push({
        club_id: m.club_id,
        club_name: m.club_name || null,
        role: (m.role || '').toLowerCase(),
        is_primary: !!m.is_primary,
      });
    });
    setClubOptions(unique);

    if (!clubId && unique.length) {
      const managerClub = unique.find((m) => m.role === 'manager');
      const primaryClub = unique.find((m) => m.is_primary);
      const fallback = managerClub || primaryClub || unique[0];
      if (fallback?.club_id) setClubId(fallback.club_id);
    }
  }, [memberships, clubId]);

  useEffect(() => {
    if (!clubId) {
      setReadOnly(true);
      return;
    }
    if (siteRole === 'super-admin') {
      setReadOnly(false);
      return;
    }
    const membershipForClub = (memberships || []).find((m) => m?.club_id === clubId);
    const hasManagerAccess = (membershipForClub?.role || '').toLowerCase() === 'manager';
    setReadOnly(!hasManagerAccess);
  }, [clubId, memberships, siteRole]);

  const handleSearch = () => { fetchSOPs(); Keyboard.dismiss(); };

  const openEdit = (item) => {
    if (readOnly) {
      Alert.alert('Read Only', 'You do not have permission to edit SOPs for this club.');
      return;
    }
    setEditingSop(item);
    setEditText(item?.text ?? '');
    setModalMode('edit');
  };

  const openCreate = () => {
    setEditingSop(null);
    setEditText('');
    setModalMode('create');
  };

  const closeModal = () => {
    setModalMode(null);
    setEditingSop(null);
    setEditText('');
  };

  const handleSave = async () => {
    const trimmed = editText.trim();
    if (!trimmed) {
      Alert.alert('Missing Text', 'SOP text cannot be empty.');
      return;
    }
    if (!modalMode) return;
    setLoading(true);
    try {
      if (modalMode === 'edit' && editingSop?.id) {
        await authedFetch(`/sops/${editingSop.id}`, { method: 'PUT', body: JSON.stringify({ text: trimmed }) });
        closeModal();
        await fetchSOPs();
        Alert.alert('Saved', 'SOP updated successfully.');
      } else if (modalMode === 'create') {
        await authedFetch('/sops', {
          method: 'POST',
          body: JSON.stringify({
            club_id: clubId,
            role: role === 'All Roles' ? null : role,
            text: trimmed,
          }),
        });
        closeModal();
        await fetchSOPs();
        Alert.alert('Created', 'SOP created successfully.');
      }
    } catch (e) {
      console.error('Save SOP failed:', e);
      Alert.alert('Error', String(e?.message || e));
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = () => {
    if (!(modalMode === 'edit' && editingSop?.id)) return;

    const doDelete = async () => {
      setLoading(true);
      try {
        await authedFetch(`/sops/${editingSop.id}`, { method: 'DELETE' });
        closeModal();
        await fetchSOPs();
        Alert.alert('Deleted', 'SOP removed successfully.');
      } catch (e) {
        console.error('Delete SOP failed:', e);
        Alert.alert('Error', String(e?.message || e));
      } finally {
        setLoading(false);
      }
    };

    if (Platform.OS === 'web') {
      const ok = typeof window !== 'undefined' ? window.confirm('Delete this SOP? This action cannot be undone.') : true;
      if (ok) doDelete();
      return;
    }

    Alert.alert(
      'Delete SOP',
      'Delete this SOP? This action cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: doDelete },
      ]
    );
  };

  const renderItem = ({ item }) => (
    <Pressable onPress={() => openEdit(item)}>
      <View style={styles.resultItem}>
        <Text style={styles.resultText}>{item.text}</Text>
      </View>
    </Pressable>
  );

  const handleResetFromLocal = useCallback(() => {
    if (readOnly) {
      Alert.alert('Access Denied', 'You need manager or super-admin permissions to reset SOPs.');
      return;
    }
    console.log('Reset from Local pressed');

    const doReset = async () => {
      console.log('Reset confirmed, calling API');
      setLoading(true);
      try {
        await authedFetch('/admin/reset-sops-from-local', { method: 'POST', body: JSON.stringify({}) });
        await fetchSOPs();
        Alert.alert('Done', 'SOPs have been reset from local.');
      } catch (e) {
        console.error('Reset SOPs failed:', e);
        Alert.alert('Error', String(e?.message || e));
      } finally {
        setLoading(false);
      }
    };

    // On web, Alert only supports a single OK button. Use window.confirm.
    if (Platform.OS === 'web') {
      const ok = typeof window !== 'undefined' ? window.confirm('This will delete ALL SOPs in the database and re-import from local files. Continue?') : true;
      if (ok) doReset();
      return;
    }

    Alert.alert(
      'Reset SOPs',
      'This will delete ALL SOPs in the database and re-import from local files. Continue?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Reset', style: 'destructive', onPress: doReset },
      ]
    );
  }, [authedFetch, fetchSOPs, readOnly]);

  if (!clubId) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator size="large" />
        <Text style={{ marginTop: 8 }}>Loading your club…</Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: '#dce0e3' }}>
      {/* Sidebar Filters (role only; club is driven by login) */}
      <View style={{ width: 220, padding: 20, backgroundColor: '#3d5a7a' }}>
        <Text style={{ fontSize: 18, color: '#99ddff', paddingVertical: 5 }}>Club</Text>
        {clubOptions.length === 0 ? (
          <Text style={{ color: '#cfe8ff', paddingVertical: 4 }}>No clubs available.</Text>
        ) : (
          clubOptions.map((c) => {
            const isActive = clubId === c.club_id;
            return (
              <Text
                key={`club-${c.club_id}`}
                onPress={() => setClubId(c.club_id)}
                style={{
                  color: isActive ? '#fff' : '#cfe8ff',
                  fontWeight: isActive ? '700' : '400',
                  paddingVertical: 4,
                }}
              >
                {(c.club_name || 'Unnamed Club')} ({c.role === 'manager' ? 'Manager' : 'Member'})
              </Text>
            );
          })
        )}

        <View style={{ marginTop: 16 }}>
          <Text style={{ fontSize: 18, color: '#99ddff', paddingVertical: 5 }}>Role Filter</Text>
        </View>

        {/* If you want a dropdown, uncomment and ensure Picker is imported */}
        {/*
        <Picker selectedValue={role} onValueChange={setRole}>
          {roles.map((r) => (
            <Picker.Item key={r} label={r} value={r} />
          ))}
        </Picker>
        */}
        {/* Simple text list alternative */}
        {roles.map((r) => (
          <Text
            key={r}
            onPress={() => setRole(r)}
            style={{
              color: r === role ? '#fff' : '#cfe8ff',
              fontWeight: r === role ? '700' : '400',
              paddingVertical: 4
            }}
          >
            {r}
          </Text>
        ))}
      </View>

      {/* SOP List and Search */}
      <View style={{ flex: 1, padding: 10, marginLeft: 20 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <Text style={{ fontSize: 18, fontWeight: '600' }}>SOP Browser</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <View style={{ width: 140, marginRight: 10 }}>
              <Button title="Add SOP" color="#2e7d32" onPress={openCreate} />
            </View>
            <View style={{ width: 180 }}>
              <Button title="Reset from Local" color="#b00020" onPress={handleResetFromLocal} />
            </View>
          </View>
        </View>
        {readOnly && (
          <View
            style={{
              backgroundColor: '#fef2f2',
              borderColor: '#fecaca',
              borderWidth: 1,
              padding: 10,
              borderRadius: 8,
              marginBottom: 10,
            }}
          >
            <Text style={{ color: '#b91c1c', fontWeight: '600' }}>
              You have read-only access for this club. SOPs may be viewed but not edited.
            </Text>
          </View>
        )}
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search SOPs (semantic)…"
          placeholderTextColor="#888"
          style={styles.searchInput}
          onSubmitEditing={handleSearch}
          returnKeyType="search"
        />
        {loading ? (
          <ActivityIndicator size="large" />
        ) : (
          <FlatList
            data={sops}
            keyExtractor={(item, index) => String(item.id ?? index)} // prefer DB id
            renderItem={renderItem}
            contentContainerStyle={styles.resultsList}
          />
        )}
        {/* Edit Modal */}
        <Modal visible={modalMode !== null} transparent animationType="fade" onRequestClose={closeModal}>
          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: '90%', maxWidth: 800, backgroundColor: '#fff', borderRadius: 12, padding: 16 }}>
              <Text style={{ fontSize: 18, fontWeight: '700', marginBottom: 8 }}>{modalMode === 'create' ? 'New SOP' : 'Edit SOP'}</Text>
              <Text style={{ color: '#555', marginBottom: 6 }}>
                {modalMode === 'create' ? 'Add SOP text below, then Create.' : 'Tap the text below to modify, then Save.'}
              </Text>
              <TextInput
                value={editText}
                onChangeText={setEditText}
                multiline
                style={{
                  minHeight: 200,
                  maxHeight: 400,
                  borderWidth: 1,
                  borderColor: '#ccc',
                  borderRadius: 8,
                  padding: 10,
                  textAlignVertical: 'top'
                }}
                placeholder="Edit SOP text..."
              />
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 12 }}>
                {modalMode === 'edit' && (
                  <View style={{ marginRight: 8 }}>
                    <Button title="Delete" color="#b00020" onPress={handleDelete} />
                  </View>
                )}
                <View style={{ marginRight: 8 }}>
                  <Button title="Cancel" onPress={closeModal} />
                </View>
                <Button
                  title={modalMode === 'create' ? 'Create' : 'Save'}
                  onPress={handleSave}
                  color="#1565c0"
                />
              </View>
            </View>
          </View>
        </Modal>
      </View>
    </View>
  );
}
