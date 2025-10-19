import { StyleSheet } from 'react-native';

export default StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#dce0e3', 
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  welcomeText: {
    fontSize: 24,
    textAlign: 'center',
    marginBottom: 20,
    color: '#333',
    paddingHorizontal: 20,
    padding: 25, //new
    fontWeight: 400,
  },
  searchInput: {
    width: '100%',
    maxWidth: 600,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderColor: '#182a3d',
    borderWidth: 2,
    borderRadius: 8,
    fontSize: 16,
    backgroundColor: '#f9f9f9',
    marginVertical: 25, //new 
  },
  resultsList: {
    marginTop: 20,
    paddingHorizontal: 20,
    width: '100%',
  },
  resultItem: {
    marginBottom: 16,
    padding: 12,
    backgroundColor: '#f0f0f0',
    borderRadius: 8,
  },
  resultText: {
    fontSize: 16,
    color: '#333',
  },
  resultScore: {
    fontSize: 12,
    color: '#666',
    marginTop: 4,
  },
  chatContainer: {
    flex: 1,
    paddingHorizontal: 16,
    marginBottom: 10,
  },
  
  userMessage: {
    backgroundColor: '#DCF8C6',
    padding: 10,
    borderRadius: 10,
    marginVertical: 5,
    alignSelf: 'flex-end',
    maxWidth: '80%',
  },
  
  aiMessage: {
    backgroundColor: '#E8E8E8',
    padding: 10,
    borderRadius: 10,
    marginVertical: 5,
    alignSelf: 'flex-start',
    maxWidth: '80%',
  },
  
  messageLabel: {
    fontWeight: 'bold',
    marginBottom: 4,
  },
  
  messageText: {
    fontSize: 16,
  },
  
  gptResponseToggle: {
    color: '#007bff',
    marginTop: 10,
    textAlign: 'center',
  },
  

  // ✅ NAVIGATION BAR BACKGROUND + LAYOUT
  navBar: {
    backgroundColor: '#182a3d',   // Dark navy background for nav bar
    borderTopWidth: 1,
    borderTopColor: '#99ddff',    // Light blue outline at top of bar
    flexDirection: 'row',         // Items side by side
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingVertical: 12,
  },

  // ✅ DEFAULT NAV TEXT STYLE
  navText: {
    color: '#182a3d',             // Light blue text
    fontSize: 16,
    fontWeight: '600',
  },

  // ✅ ACTIVE NAV ITEM STYLE (the highlighted/selected tab)
  navTextActive: {
    color: '#253f5c',             // Lighter navy for active item
    fontSize: 16,
    fontWeight: '700',
    textDecorationLine: 'underline', // <-- remove this line if you don’t want underline
  },
premadeHeader: {
  color: '#182a3d',
  fontWeight: '700',
  fontSize: 18,
  marginBottom: 12,
  // no need for alignSelf now, the container centers it
},
  //styles for questions premade section on home screen
  premadeContainer: {
  flexDirection: 'row',   // side by side
  justifyContent: 'center',
  width: '100%',
  maxWidth: 600,
  paddingHorizontal: 10, 
  gap: 12,  
},

premadeSection: {
  width: '100%',
  alignItems: 'center', // center children horizontally
  marginTop: 20,
  marginBottom: 30,
},
premadeBox: {
  flex: 1,
  flexBasis: '45%',
  //maxWidth: 180,  // limit width per box for nicer spacing
  backgroundColor: '#182a3d',
  borderColor: '#99ddff',
  borderWidth: 1,
  borderRadius: 10,
  padding: 16,
  marginHorizontal: 6,
},

premadeQuestion: {
  color: '#99ddff', // light blue text
  fontWeight: '700',
  fontSize: 16,
  marginBottom: 8,
},

premadeAnswer: {
  color: '#E8E8E8', // light blue text
  fontWeight: '400',
  fontSize: 14,
},

});
