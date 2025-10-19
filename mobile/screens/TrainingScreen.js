import { useEffect, useState } from 'react';
import { View, Text, TextInput, FlatList, ActivityIndicator, Keyboard, Picker } from 'react-native';
import styles from '../styles';

export default function TrainingScreen() {
  const [sections, setSections] = useState(['All Sections']);
  const [section, setSection] = useState('All Sections');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);

  const fetchTraining = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (section && section !== 'All Sections') params.append('section', section);
      if (query) params.append('query', query);

      const res = await fetch(`http://127.0.0.1:8081/training?${params.toString()}`);
      const data = await res.json();
      setEntries(data);
    } catch (error) {
      console.error('Failed to fetch training content:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTraining();
  }, [section]);

  const handleSearch = () => {
    fetchTraining();
    Keyboard.dismiss();
  };

  const renderItem = ({ item }) => (
    <View style={styles.resultItem}>
      <Text style={styles.resultText}>{item.text}</Text>
    </View>
  );

  // Fetch list of sections from backend when screen mounts
  useEffect(() => {
    const fetchSections = async () => {
      try {
        const res = await fetch(`http://127.0.0.1:8081/training/sections`);
        const data = await res.json();
        setSections(['All Sections', ...data]);
      } catch (error) {
        console.error('Failed to fetch sections:', error);
      }
    };

    fetchSections();
  }, []);

  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: '#dce0e3' }}>
      {/* Sidebar Filters */}
      <View style={{ width: 200, padding: 20, backgroundColor: '#3d5a7a'  }}>
        <Text style={{fontsize: 24, color: '#99ddff', paddingVertical: 5}}>Section</Text>
        <Picker selectedValue={section} onValueChange={setSection}>
          {sections.map((s) => (
            <Picker.Item key={s} label={s} value={s} />
          ))}
        </Picker>
      </View>

      {/* Training Content & Search */}
      <View style={{ flex: 1, padding: 10, marginLeft: 20}}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search training..."
          placeholderTextColor="#888"
          style={styles.searchInput}
          onSubmitEditing={handleSearch}
          returnKeyType="search"
        />
        {loading ? (
          <ActivityIndicator size="large" />
        ) : (
          <FlatList
            data={entries}
            keyExtractor={(item, index) => index.toString()}
            renderItem={renderItem}
            contentContainerStyle={styles.resultsList}
          />
        )}
      </View>
    </View>
  );
}
