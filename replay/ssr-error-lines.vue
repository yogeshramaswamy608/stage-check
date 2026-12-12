<script setup lang="ts">
const ssrTest = import.meta.server && useRoute().query.ssr === '1'
if (ssrTest) throw (
  new Error('Server-render test error'))
</script>
