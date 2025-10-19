import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { View, TextInput, Text, Keyboard, FlatList, TouchableOpacity, ScrollView, Alert, KeyboardAvoidingView, Platform, Dimensions } from 'react-native';
import { Picker } from '@react-native-picker/picker';
import { StatusBar } from 'expo-status-bar';
import { useAuth0 } from '@auth0/auth0-react';
import styles from '../styles';
import Constants from 'expo-constants';
import { useAccess } from '../auth/AccessContext';

//const API_BASE = (process.env.EXPO_PUBLIC_API_BASE || 'http://localhost:3000')
const API_BASE = (process.env.EXPO_PUBLIC_API_BASE || 'http://localhost:3000').replace(/\/+$/, '');
const AUDIENCE = 'https://thryveclubs.pro/api';
const SCOPE = 'openid profile email offline_access';

const PROMPT_GLOBAL_KEY = '__thryvePromptOverrides';

const IMPORTANT_MODEL_PATTERNS = [
  'gpt-5',
  'gpt-4o',
  'gpt-4.1',
  'gpt-4',
  'o1',
  'o3',
  'o4',
];



const ensureUniqueById = (options = []) => {
  const seen = new Set();
  return options.filter((opt) => {
    const id = opt?.id;
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

const hasSecondHyphen = (id) => {
  if (!id) return false;
  const first = id.indexOf('-');
  if (first === -1) return false;
  return id.indexOf('-', first + 1) !== -1;
};

const selectCuratedModels = (options = []) => {
  if (!Array.isArray(options) || options.length === 0) return [];
  const patterns = IMPORTANT_MODEL_PATTERNS.map((pattern) => pattern.toLowerCase());
  const curated = options.filter((opt) => {
    const id = String(opt?.id || '').toLowerCase();
    if (!id) return false;
    if (id.includes('audio') || id.includes('realtime')) return false;
    if (hasSecondHyphen(id)) return false;
    return patterns.some((pattern) => id === pattern || id.startsWith(`${pattern}-`));
  });
  const uniqueCurated = ensureUniqueById(curated);
  if (uniqueCurated.length > 0) return uniqueCurated;
  return ensureUniqueById(options.slice(0, 1));
};

export default function HomeScreen({ navigation }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [gptResponse, setGptResponse] = useState('');
  const [showSources, setShowSources] = useState(false);
  const [conversation, setConversation] = useState([]);
  const [loading, setLoading] = useState(false);
  const [conversations, setConversations] = useState([]); // sidebar history
  const [activeConversationId, setActiveConversationId] = useState(null); // currently open conversation
  const [modelOptions, setModelOptions] = useState([]);
  const [selectedModel, setSelectedModel] = useState(null);
  const [showAllModels, setShowAllModels] = useState(false);
  const scrollViewRef = useRef(null);
  const scrollToBottom = () => scrollViewRef.current?.scrollToEnd({ animated: true });
  const shouldAutoScrollRef = useRef(false);
  const onContentSizeChange = () => {
    if (shouldAutoScrollRef.current) {
      scrollToBottom();
      shouldAutoScrollRef.current = false;
    }
  };
  const [openInfo, setOpenInfo] = useState({}); // {index: true}

  const {
    isLoading,
    isAuthenticated,
    user,
    loginWithRedirect,
    logout,
    getAccessTokenSilently
  } = useAuth0();
  const { setAccess, resetAccess, memberships } = useAccess();

  const defaultMembership = useMemo(() => {
    const managerClub = memberships.find(
      (m) => (m?.role || '').toLowerCase() === 'manager'
    );
    if (managerClub) return managerClub;

    const primary = memberships.find((m) => m?.is_primary);
    if (primary) return primary;

    return memberships[0] ?? null;
  }, [memberships]);

  const clubOptions = useMemo(() => {
    const seen = new Set();
    return memberships.reduce((acc, membership) => {
      const clubId = membership?.club_id;
      if (!clubId || seen.has(clubId)) return acc;
      seen.add(clubId);
      acc.push({
        id: String(clubId),
        clubId,
        name: membership?.club_name || membership?.club?.name || `Club #${clubId}`,
        role: (membership?.role || '').toLowerCase(),
        is_primary: !!membership?.is_primary,
      });
      return acc;
    }, []);
  }, [memberships]);

  const [selectedClubId, setSelectedClubId] = useState(null);

  useEffect(() => {
    if (!clubOptions.length) {
      setSelectedClubId(null);
      return;
    }

    setSelectedClubId((prev) => {
      if (clubOptions.length === 1) {
        const onlyId = clubOptions[0].id;
        return prev === onlyId ? prev : onlyId;
      }
      if (prev && clubOptions.some((club) => club.id === prev)) {
        return prev;
      }
      return null;
    });
  }, [clubOptions]);

  const activeClub = useMemo(
    () => clubOptions.find((club) => club.id === selectedClubId) || null,
    [clubOptions, selectedClubId]
  );

  const activeClubIdNumber = activeClub?.clubId ?? null;
  const activeClubName = activeClub?.name || null;
  const welcomeSuffix = activeClubIdNumber
    ? 'Ask a question to get started.'
    : clubOptions.length > 1
      ? 'Select a club to get started.'
      : 'Ask a question to get started.';
  const welcomeMessage = `Welcome to Thryve Ops${activeClubName ? ` ${activeClubName}` : ''}${
    isAuthenticated && user?.nickname ? ` ${user.nickname}` : ''
  }! ${welcomeSuffix}`;

  useEffect(() => {
    if (!isAuthenticated) {
      resetAccess();
      setModelOptions([]);
      setSelectedModel(null);
      setShowAllModels(false);
    }
  }, [isAuthenticated, resetAccess]);

  useEffect(() => {
    setResults([]);
    setShowSources(false);
  }, [selectedClubId]);

  const loadConversations = async (tokenFromCaller) => {
    try {
      const token = tokenFromCaller || await getAccessTokenSilently({ authorizationParams: { audience: AUDIENCE, scope: SCOPE } });
      const res = await fetch(`${API_BASE}/conversations`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to load conversations');
      const items = await res.json();
      setConversations(items || []);
    } catch (e) {
      console.warn('Could not load conversations:', e?.message || e);
    }
  };

  const loadModelOptions = useCallback(async (tokenFromCaller, opts = {}) => {
    try {
      const token = tokenFromCaller || await getAccessTokenSilently({ authorizationParams: { audience: AUDIENCE, scope: SCOPE } });
      const refreshParam = opts?.forceRefresh ? '?refresh=1' : '';
      const res = await fetch(`${API_BASE}/chat/models${refreshParam}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to load chat models');
      const items = await res.json();
      if (Array.isArray(items)) {
        const curated = selectCuratedModels(items);
        setModelOptions(items);
        setShowAllModels(false);
        setSelectedModel((prev) => {
          if (prev && items.some((opt) => opt?.id === prev)) return prev;
          return curated[0]?.id ?? items[0]?.id ?? prev ?? null;
        });
      }
    } catch (e) {
      console.warn('Could not load chat models:', e?.message || e);
    }
  }, [getAccessTokenSilently]);

  useEffect(() => {
    (async () => {
      if (!isAuthenticated || isLoading) return;
      try {
        const token = await getAccessTokenSilently({
          authorizationParams: { audience: AUDIENCE, scope: SCOPE }
        });
        const syncRes = await fetch(`${API_BASE}/auth/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        });
        const syncData = await syncRes.json();
        if (!syncRes.ok) {
          throw new Error(syncData?.error || 'auth_sync_failed');
        }
        const nextMemberships = Array.isArray(syncData?.memberships) ? syncData.memberships : [];
        const syncSiteRole = (syncData?.site_role || syncData?.user?.site_role || 'member').toLowerCase();
        setAccess({ siteRole: syncSiteRole, memberships: nextMemberships });
        // After auth sync, load existing conversations for this user
        await loadConversations(token);
        await loadModelOptions(token, { forceRefresh: true });
      } catch (e) {
          if (String(e?.message || '').includes('Missing Refresh Token')) {
            await loginWithRedirect({
              authorizationParams: { audience: AUDIENCE, scope: SCOPE, prompt: 'login' } // force full login once
            });
            return;
          }
        throw e;
      }
    })();
  }, [isAuthenticated, isLoading, getAccessTokenSilently, loginWithRedirect, setAccess, loadModelOptions]);

  const createConversationIfNeeded = async () => {
    if (activeConversationId) return activeConversationId;
    try {
      const token = await getAccessTokenSilently({ authorizationParams: { audience: AUDIENCE, scope: SCOPE } });
      const res = await fetch(`${API_BASE}/conversations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({}),
      });
      const conv = await res.json();
      if (res.ok && conv?.id) {
        setConversations(prev => [conv, ...prev]);
        setActiveConversationId(conv.id);
        return conv.id;
      } else {
        throw new Error(conv?.error || 'Failed to create conversation');
      }
    } catch (e) {
      console.error('Create conversation failed', e);
      Alert.alert('Error', 'Unable to start a new conversation.');
      return null;
    }
  };

  const loadConversationMessages = async (conversationId, opts = {}) => {
    try {
      // auto-scroll when loading a conversation
      shouldAutoScrollRef.current = true;
      const token = await getAccessTokenSilently({ authorizationParams: { audience: AUDIENCE, scope: SCOPE } });
      const res = await fetch(`${API_BASE}/conversations/${conversationId}/messages`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const msgs = await res.json();
      if (!res.ok) throw new Error(msgs?.error || 'Failed to load messages');
      // msgs are array of {role, content, created_at, tokens_in?, tokens_out?, model?}
      setConversation(msgs.map(m => ({
        role: m.role,
        content: m.content,
        created_at: m.created_at,
        tokens_in: m.tokens_in,
        tokens_out: m.tokens_out,
        model: m.model,
      })));
      setGptResponse('');
      if (!opts.preserveResults) {
        setResults([]);
        setShowSources(false);
      }
      setOpenInfo({});
    } catch (e) {
      console.error('Load conversation messages failed', e);
      Alert.alert('Error', 'Unable to load conversation messages.');
    }
  };

  const handleDeleteConversation = async (conversationId) => {
    try {
      const token = await getAccessTokenSilently({ authorizationParams: { audience: AUDIENCE, scope: SCOPE } });
      const res = await fetch(`${API_BASE}/conversations/${conversationId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || 'Delete failed');
      }
      setConversations(prev => prev.filter(c => c.id !== conversationId));
      if (activeConversationId === conversationId) {
        setActiveConversationId(null);
        setConversation([]);
        setGptResponse('');
        setResults([]);
      }
    } catch (e) {
      console.error('Delete conversation failed', e);
      Alert.alert('Error', 'Unable to delete conversation.');
    }
  };

  const handleNewChat = () => {
    setActiveConversationId(null);
    setConversation([]);
    setGptResponse('');
    setResults([]);
    setQuery('');
  };

  const curatedModelOptions = useMemo(() => selectCuratedModels(modelOptions), [modelOptions]);
  const displayModelOptions = useMemo(() => {
    if (!Array.isArray(modelOptions) || modelOptions.length === 0) return [];
    if (showAllModels) return ensureUniqueById(modelOptions);
    const curated = ensureUniqueById([...curatedModelOptions]);
    const selected = selectedModel ? modelOptions.find((opt) => opt?.id === selectedModel) : null;
    if (selected && selected.id && !curated.some((opt) => opt?.id === selected.id)) {
      curated.push(selected);
    }
    return ensureUniqueById(curated);
  }, [modelOptions, curatedModelOptions, showAllModels, selectedModel]);
  const fallbackModelId = displayModelOptions[0]?.id ?? modelOptions[0]?.id ?? null;
  const activeModelId = selectedModel || fallbackModelId;

  const handleSubmit = async () => {
    if (!query.trim()) return;
  
    if (isLoading) { console.warn('Auth still loading'); return; }
    if (!isAuthenticated) {
      await loginWithRedirect({ authorizationParams: { audience: AUDIENCE, scope: SCOPE } });
      return;
    }

    if (!activeClubIdNumber) {
      Alert.alert('Select a Club', 'Choose which club you would like to search before asking a question.');
      return;
    }
  
    const userMessage = { role: 'user', content: query };
    const loadingMessage = { role: 'assistant', content: '...' };
    const updatedConversation = [...conversation, userMessage, loadingMessage];
    setConversation(updatedConversation);
    // Scroll after adding the loading message
    shouldAutoScrollRef.current = true;
    setGptResponse(''); setQuery(''); setShowSources(false); setLoading(true); Keyboard.dismiss();
  
    try {
      const token = await getAccessTokenSilently({
        authorizationParams: { audience: AUDIENCE, scope: SCOPE }
      });

      // Ensure a conversation exists (for first message)
      const convId = await createConversationIfNeeded();
      if (!convId) throw new Error('Failed to initialize conversation');
  	
      const searchRes = await fetch(`${API_BASE}/search?club_id=${encodeURIComponent(activeClubIdNumber)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ query }),
      });
      const data = await searchRes.json();
      if (!searchRes.ok) {
        throw new Error(data?.detail || data?.error || `search_failed_${searchRes.status}`);
      }
      setResults(data);
      const sopTexts = data.map(item => item.text);

      const modelToSend = selectedModel || fallbackModelId;
      const chatPayload = {
        message: query,
        sops: sopTexts,
        history: updatedConversation.slice(0, -1),
        conversation_id: convId,
      };
      if (modelToSend) chatPayload.model = modelToSend;
      if (typeof window !== 'undefined' && window[PROMPT_GLOBAL_KEY] && typeof window[PROMPT_GLOBAL_KEY] === 'object') {
        const promptOverride = window[PROMPT_GLOBAL_KEY]['system_prompt'];
        if (promptOverride && String(promptOverride).trim()) {
          chatPayload.prompt_override = String(promptOverride);
        }
      }

      const gptRes = await fetch(`${API_BASE}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(chatPayload),
      });
      const gptData = await gptRes.json();
      if (!gptRes.ok) {
        throw new Error(gptData?.error || 'chat_failed');
      }
      if (gptData?.model && modelOptions.some(opt => opt?.id === gptData.model)) {
        setSelectedModel(gptData.model);
      }

      setGptResponse(gptData.response);
      setConversation(prev => {
        // Remove the trailing loading message and append real answer
        const withoutLoading = prev.slice(0, -1);
        return [...withoutLoading, { role: 'assistant', content: gptData.response, model: gptData.model }];
      });
      // Scroll to bottom once the assistant reply is added
      shouldAutoScrollRef.current = true;
      // Refresh conversations list and messages so tokens show for the last assistant message
      await loadConversations(token);
      shouldAutoScrollRef.current = true;
      await loadConversationMessages(convId, { preserveResults: true });
    } catch (err) {
      console.error('Search or GPT error:', err);
      setConversation(prev => [...prev.slice(0, -1), { role: 'assistant', content: 'Sorry, something went wrong. Please try again.' }]);
      const message = String(err?.message || '');
      if (message === 'missing_club_membership' || message === 'missing_club_selection') {
        Alert.alert('Membership Required', 'We could not determine which club you belong to. Please contact an administrator.');
      } else if (message.includes('club_access_denied') || message.includes('manager_access_required')) {
        Alert.alert('Access Denied', 'You do not have permission to search SOPs for that club.');
      } else if (message.includes('search_failed_403')) {
        Alert.alert('Access Denied', 'You do not have permission to search SOPs for that club.');
      } else {
        Alert.alert('Error', 'Something went wrong. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const isMobile = Platform.OS === 'ios' || Platform.OS === 'android' || Dimensions.get('window').width < 768;

  // Picker size adjustments
  const clubPickerWidth = (isMobile ? 180 : 220) * 0.66; // reduce width by 1/3
  const modelPickerWidth = (isMobile ? 180 : 240) * 0.66; // reduce width by 1/3
  const pickerHeight = Platform.OS === 'ios' ? 32 * 0.75 : 44 * 0.75; // reduce height by 25%

  // Local date-time formatting (consistent with Admin page helpers)
  const hasTZ = (s) => /Z|[\+\-]\d{2}:?\d{2}$/i.test(String(s || ''));
  const isDateOnly = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const normalizeFraction = (s) => String(s || '').replace(/(\.\d{3})\d+/, '$1');
  const parseLocal = (s) => {
    if (!s) return null;
    const str = String(s).trim();
    if (isDateOnly(str)) return new Date(`${str}T00:00:00`);
    if (hasTZ(str)) return new Date(normalizeFraction(str));
    const withT = str.includes('T') ? str : str.replace(' ', 'T');
    return new Date(normalizeFraction(withT));
  };
  const formatLocalDateTime = (s) => {
    const d = parseLocal(s);
    if (!d || Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(undefined, {
      month: 'short', day: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  };

  const premadeItems = [
    {
      question: "What is the proper dress code for members and guests at the golf course?",
      answer: "The proper dress code for members and guests at the golf course requires normal and sensible golf attire while on the course and in practice areas."
    },
    {
      question: "What are the rules for using golf carts on the course?",
      answer: "Only golf carts owned by the club can be used; private carts are prohibited. Golf carts must remain on the paths where indicated."
    },
    {
      question: "What are the procedures for lost and found items at the club?",
      answer: "Lost items can be returned to the main office. Guests should check with staff for assistance in locating missing belongings."
    }
  ];

  const pickerDropdownProps = Platform.OS === 'android' ? { dropdownIconColor: '#1f2937' } : {};

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <View style={{ flex: 1 }}>

        {/* Header */}
        <View style={{
          padding: 12, borderBottomWidth: 1, borderColor: '#eee',
          flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'
        }}>

          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {clubOptions.length > 0 && (
              <View style={{ alignItems: 'flex-end', marginRight: displayModelOptions.length > 0 ? 12 : 0 }}>
                <Text style={{ fontSize: 12, color: '#475569', marginBottom: 4 }}>Club</Text>
                <View style={{
                  borderWidth: 1,
                  borderColor: '#cbd5f5',       // visible border like the input box
                  borderRadius: 12,              // match input box radius
                  overflow: 'hidden',
                  width: clubPickerWidth,  // reduced width by 1/3
                  backgroundColor: '#fff',       // match "type your question" input
                  height: pickerHeight,
                }}>
                  <Picker
                    selectedValue={selectedClubId ?? ''}
                    onValueChange={(value) => {
                      if (value === null || value === undefined || value === '') {
                        setSelectedClubId(null);
                        return;
                      }
                      setSelectedClubId(String(value));
                    }}
                    style={{ height: (Platform.OS === 'ios' ? 32 : 44) * 0.75 }} // reduced height by 25%
                    enabled={clubOptions.length > 0}
                    {...pickerDropdownProps}
                  >
                    {clubOptions.length > 1 && (
                      <Picker.Item label="Select a club" value="" />
                    )}
                    {clubOptions.map((club) => (
                      <Picker.Item key={club.id} label={club.name} value={club.id} />
                    ))}
                  </Picker>
                </View>
              </View>
            )}
            {displayModelOptions.length > 0 && (
              <View style={{ alignItems: 'flex-end', marginRight: isAuthenticated ? 12 : 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'baseline', marginBottom: 4 }}>
                  <Text style={{ fontSize: 12, color: '#475569' }}>Model</Text>
                  {modelOptions.length > displayModelOptions.length && (
                    <TouchableOpacity
                      onPress={() => setShowAllModels((prev) => !prev)}
                      style={{ marginLeft: 8, paddingVertical: 2 }}
                    >
                      <Text style={{ fontSize: 12, color: '#2563eb', fontWeight: '600' }}>
                        {showAllModels ? 'Show fewer' : 'Show all'}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
                <View style={{
                  borderWidth: 1,
                  borderColor: '#cbd5f5',       // visible border like the input box
                  borderRadius: 12,              // match input box radius
                  overflow: 'hidden',
                  width: modelPickerWidth,  // reduced width by 1/3
                  backgroundColor: '#fff',       // match "type your question" input
                  height: pickerHeight,
                }}>
                  <Picker
                    selectedValue={activeModelId ?? ''}
                    onValueChange={(value) => setSelectedModel(value)}
                    style={{ height: (Platform.OS === 'ios' ? 32 : 44) * 0.75 }} // reduced height by 25%
                    {...pickerDropdownProps}
                  >
                    {displayModelOptions.map((opt) => (
                      <Picker.Item key={opt?.id} label={opt?.label || opt?.id} value={opt?.id} />
                    ))}
                  </Picker>
                </View>

              </View>
            )}

          </View>
        </View>

        {/* Body: Sidebar + Main */}
        <View style={{ flex: 1, flexDirection: 'row' }}>
          {/* Sidebar */}
          <View style={{ width: 260, borderRightWidth: 1, borderColor: '#eee', padding: 12 }}>
            <Text style={{ fontWeight: '700', marginBottom: 8 }}>Chat History</Text>
            {isAuthenticated && (
              <TouchableOpacity onPress={handleNewChat} style={{ marginBottom: 8, paddingVertical: 6, paddingHorizontal: 10, backgroundColor: '#182a3d', borderRadius: 6 }}>
                <Text style={{ color: '#fff', fontWeight: '600' }}>+ New Chat</Text>
              </TouchableOpacity>
            )}
            {conversations.length === 0 ? (
              <Text style={{ color: '#777' }}>No conversations yet.</Text>
            ) : (
              <FlatList
                data={conversations}
                keyExtractor={(item) => String(item.id)}
                ItemSeparatorComponent={() => (
                  <View style={{ height: 8, justifyContent: 'center' }}>
                    <View style={{ height: 1, backgroundColor: '#f1f5f9', marginHorizontal: 6 }} />
                  </View>
                )}
                renderItem={({ item }) => (
                  (() => {
                    const isActive = activeConversationId === item.id;
                    return (
                      <View
                        style={[
                          {
                            paddingVertical: 8,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            paddingHorizontal: 6,
                            borderRadius: 8,
                          },
                          isActive && {
                            backgroundColor: '#eef2ff',
                            borderLeftWidth: 4,
                            borderLeftColor: '#2563eb',
                          },
                        ]}
                      >
                        <TouchableOpacity
                          onPress={async () => { setActiveConversationId(item.id); await loadConversationMessages(item.id); }}
                          style={{ flex: 1, paddingRight: 8 }}
                        >
                          <View>
                            <Text
                              style={{
                                color: isActive ? '#182a3d' : '#333',
                                fontWeight: '600', // static to avoid layout shift
                                fontSize: 13,
                                lineHeight: 18,
                                flexShrink: 1,
                                maxWidth: '100%',
                                flexWrap: 'wrap',
                              }}
                            >
                              {formatConversationTitle(item)}
                            </Text>
                            <Text
                              style={{
                                marginTop: 2,
                                color: isActive ? '#1f2937' : '#777',
                                fontSize: 12,
                                fontWeight: '400', // static to avoid layout shift
                              }}
                              numberOfLines={1}
                            >
                              {formatConversationTime(item)}
                            </Text>
                          </View>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => handleDeleteConversation(item.id)} style={{ paddingHorizontal: 6, paddingVertical: 4, borderRadius: 4, backgroundColor: '#ef4444' }}>
                          <Text style={{ color: '#fff', fontSize: 12 }}>Delete</Text>
                        </TouchableOpacity>
                      </View>
                    );
                  })()
                )}
              />
            )}
          </View>

          {/* Main content */}
          <View style={{ flex: 1 }}>
            <View style={styles.container}>
              <Text style={styles.welcomeText}>{welcomeMessage}</Text>

              <ScrollView
                style={styles.chatContainer}
                ref={scrollViewRef}
                onContentSizeChange={onContentSizeChange}
              >
                {conversation.map((entry, index) => {
                  const isUser = entry.role === 'user';
                  const isAssistant = entry.role === 'assistant';
                  const isTyping = entry.content === '...';
                  const bubbleStyle = isTyping ? styles.typingMessage : isUser ? styles.userMessage : styles.aiMessage;
                  // Allow expanding info for any message (user or assistant)
                  const showToggle = !isTyping;
                  const showInfo = !!openInfo[index];
                  const prevUser = isAssistant && index > 0 && conversation[index - 1]?.role === 'user' ? conversation[index - 1] : null;
                  const tokensIn = typeof entry.tokens_in === 'number' ? entry.tokens_in : null;
                  const tokensOut = typeof entry.tokens_out === 'number' ? entry.tokens_out : null;
                  const modelId = entry?.model || null;
                  const formattedTokensIn = typeof tokensIn === 'number' ? tokensIn : '—';
                  const formattedTokensOut = typeof tokensOut === 'number' ? tokensOut : '—';
                  return (
                    <View key={index}>
                      <View style={[bubbleStyle, { position: 'relative' }]}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                          <Text style={styles.messageLabel}>{isUser ? 'You:' : 'AI:'}</Text>
                          {showToggle && (
                            <TouchableOpacity
                              onPress={() => setOpenInfo(prev => ({ ...prev, [index]: !prev[index] }))}
                              style={{ paddingHorizontal: 6, paddingVertical: 2 }}
                            >
                              <Text style={{ color: '#64748b' }}>ⓘ</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                        <Text style={styles.messageText}>
                          {isTyping ? 'ThryveOps is typing...' : entry.content}
                        </Text>
                      </View>
                      {showInfo && (
                        <View style={{
                          alignSelf: 'flex-start',
                          backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e5e7eb',
                          paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, marginTop: 4, maxWidth: '90%'
                        }}>
                          <Text style={{ color: '#475569', fontSize: 12 }}>
                            Time: {formatLocalDateTime(entry.created_at)}
                          </Text>
                          <Text style={{ color: '#475569', fontSize: 12 }}>
                            Model: {modelId || 'Unknown'}
                          </Text>
                          <Text style={{ color: '#475569', fontSize: 12 }}>
                            Tokens — In: {formattedTokensIn} | Out: {formattedTokensOut}
                          </Text>
                        </View>
                      )}
                    </View>
                  );
                })}

                {/* Move the toggle out so it always renders when there are results */}
                {Array.isArray(results) && results.length > 0 && (
                  <View style={styles.gptResponseBox}>
                    <TouchableOpacity onPress={() => setShowSources(s => !s)}>
                      <Text style={styles.gptResponseToggle}>
                        {showSources ? 'Hide SOP Sources ▲' : 'Show SOP Sources ▼'}
                      </Text>
                    </TouchableOpacity>

                    {showSources && (
                      <View style={{ maxHeight: 200 }}>
                        <FlatList
                          data={results}
                          keyExtractor={(_, i) => String(i)}
                          renderItem={({ item }) => (
                            <View style={styles.resultItem}>
                              <Text style={styles.resultText}>{item.text ?? ''}</Text>
                              <Text style={styles.resultScore}>
                                Score: {typeof item.score === 'number' ? item.score.toFixed(3) : String(item.score ?? '')}
                              </Text>
                            </View>
                          )}
                          contentContainerStyle={styles.resultsList}
                        />
                      </View>
                    )}
                  </View>
                )}
              </ScrollView>

              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Type your question..."
                placeholderTextColor="#888"
                style={styles.searchInput}
                onSubmitEditing={handleSubmit}
                returnKeyType="send"
                blurOnSubmit
                onKeyPress={({ nativeEvent }) => {
                  if (nativeEvent?.key === 'Enter' && !nativeEvent.shiftKey) {
                    nativeEvent.preventDefault && nativeEvent.preventDefault();
                    handleSubmit();
                  }
                }}
              />

              {conversation.length === 0 && !isMobile && (
              <View style={{ width: '100%', alignItems: 'stretch', paddingHorizontal: 10, marginTop: 12 }}>
                <View style={styles.premadeSection}>
                  <Text style={styles.premadeHeader}>Sample Questions</Text>
                  <View style={styles.premadeContainer}>
                    {premadeItems.map((item, idx) => (
                      <TouchableOpacity
                        key={idx}
                        style={styles.premadeBox}
                        onPress={() => setQuery(item.question)}
                        activeOpacity={0.8}
                      >
                        <Text style={styles.premadeQuestion}>{item.question}</Text>
                        <Text style={styles.premadeAnswer}>{item.answer}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              </View>
            )}
              <StatusBar style="auto" />
            </View>
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
  const formatConversationTitle = (item) => {
    const raw = String(item?.title || '').trim();
    if (raw) {
      // If backend stored an old "time — summary" format, strip the time
      const dashIdx = raw.indexOf('—');
      if (dashIdx !== -1) {
        const after = raw.slice(dashIdx + 1).trim();
        if (after) return after;
      }
      // If the title is a timestamp-only string, don't show it as the main title
      const TS_RE = /^[A-Z][a-z]{2} \d{2}, \d{4} \d{2}:\d{2} [AP]M$/;
      if (TS_RE.test(raw)) return 'Conversation';
      return raw;
    }
    return 'Conversation';
  };

  const formatConversationTime = (item) => {
    const ts = item?.updated_at || item?.created_at;
    if (!ts) return '';
    try {
      const s = String(ts);
      const d = new Date(/Z|[\+\-]\d{2}:?\d{2}$/i.test(s) ? s : s + 'Z');
      return d.toLocaleString(undefined, {
        month: 'short', day: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
    } catch (e) {
      return '';
    }
  };
