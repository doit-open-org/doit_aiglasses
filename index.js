import {AppRegistry} from 'react-native';
import App from './App';

const componentNames = ['2026090109340001', 'AiGlassesPanel'];

componentNames.forEach(componentName => {
  AppRegistry.registerComponent(componentName, () => App);
});
