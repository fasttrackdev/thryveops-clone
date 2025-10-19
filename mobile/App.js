import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createMaterialTopTabNavigator } from '@react-navigation/material-top-tabs';
import { View, Text, TouchableOpacity, StyleSheet, Image, SafeAreaView } from 'react-native';
import { useAuth0 } from '@auth0/auth0-react';
import { AuthProvider } from './auth/AuthProvider';
import { AccessProvider, useAccess } from './auth/AccessContext';
import HomeScreen from './screens/HomeScreen';
import SOPBrowserScreen from './screens/SOPBrowserScreen';
import AdminScreen from './screens/AdminScreen';

const Tab = createMaterialTopTabNavigator();

/* ✅ HEADER BAR: Thryve Ops + centered logo + login/logout button */
function HeaderBar() {
  const { loginWithRedirect, logout, isAuthenticated, isLoading } = useAuth0();

  return (
    <View style={styles.headerBar}>
      {/* Centered Thryve logo + text */}
      <View style={styles.centerLogo}>
        <Image
          source={require('./assets/thryvelogo.png')}
          style={styles.logoIcon}
          resizeMode="contain"
        />
        <Image
          source={require('./assets/thryvelogotext.png')}
          style={styles.logoText}
          resizeMode="contain"
        />
      </View>

      {/* Log In / Log Out button on the right */}
      <TouchableOpacity
        style={styles.authButton}
        onPress={() =>
          isAuthenticated
            ? logout({ logoutParams: { returnTo: window.location.origin } })
            : loginWithRedirect()
        }
        disabled={isLoading}
      >
        <Text style={styles.authButtonText}>
          {isAuthenticated ? 'Log Out' : 'Log In'}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

/* ✅ CUSTOM TAB BAR BELOW HEADER */
function MyTabBar({ state, descriptors, navigation }) {
  return (
    <View style={styles.tabBarContainer}>
      {state.routes.map((route, index) => {
        const { options } = descriptors[route.key];
        const label =
          options.tabBarLabel !== undefined
            ? options.tabBarLabel
            : options.title !== undefined
            ? options.title
            : route.name;

        const isFocused = state.index === index;

        const onPress = () => {
          const event = navigation.emit({ type: 'tabPress', target: route.key });
          if (!isFocused && !event.defaultPrevented) {
            navigation.navigate(route.name);
          }
        };

        return (
          <TouchableOpacity
            key={route.key}
            onPress={onPress}
            style={[styles.tabItem, isFocused && styles.tabItemActive]}
          >
            <Text style={[styles.tabLabel, isFocused && styles.tabLabelActive]}>
              {label}
            </Text>
            {isFocused && <View style={styles.indicator} />}
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

/* ✅ MAIN TABS (Home, SOP Browser, Admin) */
function MainTabs() {
  const { siteRole, memberships } = useAccess();
  const isSuperAdmin = siteRole === 'super-admin';
  const isManager = memberships.some((m) => (m?.role || '').toLowerCase() === 'manager');

  return (
    <Tab.Navigator tabBar={(props) => <MyTabBar {...props} />}>
      <Tab.Screen name="Home" component={HomeScreen} />
      {(isSuperAdmin || isManager) && (
        <Tab.Screen name="SOP Browser" component={SOPBrowserScreen} />
      )}
      {isSuperAdmin && <Tab.Screen name="Admin" component={AdminScreen} />}
    </Tab.Navigator>
  );
}

/* ✅ ROOT APP */
export default function App() {
  return (
    <AuthProvider>
      <AccessProvider>
        <NavigationContainer>
          <SafeAreaView style={{ flex: 1, backgroundColor: '#182a3d' }}>
            <HeaderBar />
            <MainTabs />
          </SafeAreaView>
        </NavigationContainer>
      </AccessProvider>
    </AuthProvider>
  );
}

/* ✅ STYLES */
const styles = StyleSheet.create({
  headerBar: {
    height: 90,
    backgroundColor: '#182a3d',
    borderBottomColor: '#99ddff',
    borderBottomWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerLogo: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoIcon: {
    height: 55,
    width: 55,
    marginRight: 6,
  },
  logoText: {
    height: 55,
    width: 180,
  },
  authButton: {
    position: 'absolute',
    right: 20,
    top: '50%',
    transform: [{ translateY: -16 }],
    backgroundColor: '#253f5c',
    paddingVertical: 8,
    paddingHorizontal: 20,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#99ddff',
  },
  authButtonText: {
    color: '#99ddff',
    fontWeight: '700',
    fontSize: 14,
  },
  tabBarContainer: {
    flexDirection: 'row',
    backgroundColor: '#182a3d',
    borderBottomColor: '#99ddff',
    borderBottomWidth: 1,
  },
  tabItem: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
  },
  tabItemActive: {
    backgroundColor: '#253f5c',
  },
  tabLabel: {
    color: '#99ddff',
    fontWeight: '600',
    fontSize: 14,
  },
  tabLabelActive: {
    color: '#99ddff',
    fontWeight: '700',
  },
  indicator: {
    position: 'absolute',
    bottom: 0,
    height: 3,
    width: '100%',
    backgroundColor: '#99ddff',
  },
});
